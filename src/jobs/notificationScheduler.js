// ─── Récapitulatifs groupés par courriel (1×/jour ou 2×/jour, par rôle) ──────
// Remplace l'ancien job "morningDigest" (heure unique fixe, 7h30) par un
// vérificateur périodique : chaque rôle choisit sa propre cadence et heure(s)
// via le Setting "notificationConfig" (voir AdminView.jsx côté frontend).
// Un cron toutes les 10 minutes est plus simple et plus robuste qu'enregistrer/
// désenregistrer dynamiquement des jobs node-cron à chaque modification de la
// configuration par l'administrateur.
const cron = require("node-cron");
const { PrismaClient } = require("@prisma/client");
const { sendEmail, buildDigestHtml } = require("../services/emailService");
const { isPendingForRole, isPendingC1, isPendingC2, isPendingC3 } = require("../utils/workflow");
const { loadNotificationConfig, todayLabel, fillTokens, ROLE_LABELS } = require("../utils/notify");

const prisma = new PrismaClient();

const ROLE_COLORS = {
  A: "#0284c7", A2: "#2563eb", B: "#7c3aed",
  C1: "#ea580c", C2: "#0891b2", C3: "#16a34a",
  C1_ACHAT: "#ea580c", C1_ACTIVITE: "#ea580c",
};

// Renvoie le nombre de demandes en attente pour un rôle donné, en suivant la
// même logique que pendingA/pendingA2/.../pendingC3 dans dlc-app/src/views/Dashboard.jsx.
// Le rôle C1 (agent administratif) peut être limité à un seul type de demande — voir
// AdminView.jsx — d'où les cas C1_ACHAT/C1_ACTIVITE en plus du rôle générique C1.
function countPendingForRole(role, user, roles, requests, workflowConfig) {
  const isAdmin = roles.includes("D");

  switch (role) {
    case "A":
      return requests.filter((r) => {
        if (!isPendingForRole(r, "A", workflowConfig)) return false;
        if (isAdmin) return true;
        try {
          const fd = JSON.parse(r.formData || "{}");
          return !fd.directionResponsable || fd.directionResponsable === user.name;
        } catch {
          return true;
        }
      }).length;

    case "A2":
    case "B":
      return requests.filter((r) => isPendingForRole(r, role, workflowConfig)).length;

    case "C1":
      return requests.filter((r) => isPendingC1(r, workflowConfig)).length;

    case "C1_ACHAT":
      return requests.filter((r) => r.type === "achat" && isPendingC1(r, workflowConfig)).length;

    case "C1_ACTIVITE":
      return requests.filter((r) => r.type === "activite" && isPendingC1(r, workflowConfig)).length;

    case "C2":
      return requests.filter((r) => isPendingC2(r, workflowConfig)).length;

    case "C3":
      return requests.filter((r) => isPendingC3(r)).length;

    default:
      return 0;
  }
}

// Heure courante arrondie au multiple de 10 minutes le plus proche, au format "HH:MM".
function currentTimeSlot() {
  const now = new Date();
  let minutes = Math.round(now.getMinutes() / 10) * 10;
  let hours = now.getHours();
  if (minutes === 60) { minutes = 0; hours = (hours + 1) % 24; }
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

async function runNotificationTick() {
  try {
    const nowSlot = currentTimeSlot();
    const todayStr = new Date().toISOString().slice(0, 10);

    const [users, requests, workflowSetting, config, lastSentSetting] = await Promise.all([
      prisma.user.findMany(),
      prisma.request.findMany(),
      prisma.setting.findUnique({ where: { key: "workflowConfig" } }),
      loadNotificationConfig(),
      prisma.setting.findUnique({ where: { key: "notificationLastSent" } }),
    ]);
    const workflowConfig = workflowSetting ? JSON.parse(workflowSetting.value) : undefined;
    const lastSent = lastSentSetting ? JSON.parse(lastSentSetting.value) : {};

    const appUrl = process.env.CLIENT_URL || "http://localhost:5173";
    const emailDomain = process.env.EMAIL_DOMAIN || "csslaval.gouv.qc.ca";
    const sentSlotKeys = new Set();
    let sent = 0;

    for (const user of users) {
      const roles = JSON.parse(user.roles || "[]");
      const dueItems = [];

      for (const role of roles) {
        // C1_ACHAT / C1_ACTIVITE (portée limitée de l'agent administratif) reprennent la
        // cadence/heure configurée pour le rôle générique "C1" — un seul réglage à gérer
        // pour l'administrateur, peu importe la portée attribuée à chaque personne.
        const roleCfg = config.roles[role] || (role.startsWith("C1_") ? config.roles.C1 : undefined);
        if (!roleCfg || !roleCfg.enabled) continue;
        const times = roleCfg.mode === "daily1" ? [roleCfg.time1]
          : roleCfg.mode === "daily2" ? [roleCfg.time1, roleCfg.time2]
          : [];
        const matchedTime = times.find((t) => t === nowSlot);
        if (!matchedTime) continue;

        const slotKey = `${role}:${matchedTime}`;
        if (lastSent[slotKey] === todayStr) continue; // déjà envoyé aujourd'hui pour ce rôle/heure
        sentSlotKeys.add(slotKey);

        const count = countPendingForRole(role, user, roles, requests, workflowConfig);
        if (count > 0) dueItems.push({ role, label: ROLE_LABELS[role], color: ROLE_COLORS[role], count });
      }

      if (dueItems.length === 0) continue; // rien à envoyer à cet utilisateur pour ce tick

      const total = dueItems.reduce((s, i) => s + i.count, 0);
      const date = todayLabel();
      const tokens = { nom: user.name, total: String(total), date };
      const subject = fillTokens(config.templates.approverDigest.subjectTemplate, tokens);
      const html = buildDigestHtml(dueItems, appUrl, tokens, config.templates.approverDigest);
      const email = user.email.includes("@") ? user.email : `${user.email}@${emailDomain}`;

      try {
        await sendEmail(email, subject, html);
        console.log(`[notify] récapitulatif → ${email} (${total} demande${total > 1 ? "s" : ""})`);
        sent++;
      } catch (err) {
        console.error(`[notify] échec récapitulatif à ${email} :`, err.message);
      }
    }

    if (sentSlotKeys.size > 0) {
      for (const key of sentSlotKeys) lastSent[key] = todayStr;
      await prisma.setting.upsert({
        where: { key: "notificationLastSent" },
        update: { value: JSON.stringify(lastSent) },
        create: { key: "notificationLastSent", value: JSON.stringify(lastSent) },
      });
    }

    if (sent > 0) console.log(`[notify] Tick récapitulatif terminé : ${sent} courriel(s) envoyé(s).`);
  } catch (err) {
    console.error("[notify] Erreur tick récapitulatif :", err.message);
  }
}

function scheduleNotifications() {
  // Vérifie toutes les 10 minutes, du lundi au vendredi, si l'heure courante
  // correspond à l'heure configurée d'un rôle en mode 1×/jour ou 2×/jour.
  cron.schedule("*/10 * * * 1-5", () => {
    runNotificationTick();
  }, { timezone: "America/Toronto" });

  console.log("[notify] Tâche planifiée : vérification des récapitulatifs toutes les 10 minutes, du lundi au vendredi (heure de l'Est).");
}

module.exports = { scheduleNotifications, runNotificationTick };
