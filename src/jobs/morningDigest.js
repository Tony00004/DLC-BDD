const cron = require("node-cron");
const { PrismaClient } = require("@prisma/client");
const { sendEmail, buildDigestHtml } = require("../services/emailService");
const { isPendingForRole, isPendingC1, isPendingC2, isPendingC3 } = require("../utils/workflow");

const prisma = new PrismaClient();

const ROLE_CONFIG = {
  A:  { label: "Approbateur",         color: "#0284c7" },
  A2: { label: "Approbateur +",       color: "#2563eb" },
  B:  { label: "Vérificateur",        color: "#7c3aed" },
  C1: { label: "Agent administratif", color: "#ea580c" },
  C2: { label: "Magasinier",          color: "#0891b2" },
  C3: { label: "Concierge",           color: "#16a34a" },
};

const DEFAULT_DIGEST_EMAIL_CONFIG = {
  enabledRoles: { A: true, A2: true, B: true, C1: true, C2: true, C3: true },
  subjectTemplate:  "DLC — {{total}} demande(s) en attente · {{date}}",
  greetingTemplate: "Bonjour {{nom}},",
  introTemplate:    "Voici votre récapitulatif pour le {{date}}.",
  footerTemplate:   "Ce courriel est généré automatiquement par le système DLC. Pour ne plus recevoir ces notifications, contactez votre administrateur.",
};

function fillTokens(template, tokens) {
  return String(template || "").replace(/\{\{(\w+)\}\}/g, (m, key) => (key in tokens ? tokens[key] : m));
}

// Renvoie le nombre de demandes en attente pour un rôle donné, en suivant la
// même logique que pendingA/pendingA2/.../pendingC3 dans dlc-app/src/views/Dashboard.jsx.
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

    case "C2":
      return requests.filter((r) => isPendingC2(r, workflowConfig)).length;

    case "C3":
      return requests.filter((r) => isPendingC3(r)).length;

    default:
      return 0;
  }
}

async function runMorningDigest() {
  try {
    const [users, requests, workflowSetting, digestSetting] = await Promise.all([
      prisma.user.findMany(),
      prisma.request.findMany(),
      prisma.setting.findUnique({ where: { key: "workflowConfig" } }),
      prisma.setting.findUnique({ where: { key: "digestEmailConfig" } }),
    ]);

    const workflowConfig = workflowSetting ? JSON.parse(workflowSetting.value) : undefined;
    const digestConfig   = digestSetting ? { ...DEFAULT_DIGEST_EMAIL_CONFIG, ...JSON.parse(digestSetting.value) } : DEFAULT_DIGEST_EMAIL_CONFIG;
    const enabledRoles   = { ...DEFAULT_DIGEST_EMAIL_CONFIG.enabledRoles, ...(digestConfig.enabledRoles || {}) };

    const appUrl = process.env.CLIENT_URL || "http://localhost:5173";
    const emailDomain = process.env.EMAIL_DOMAIN || "csslaval.gouv.qc.ca";
    const ADMIN_ROLES = ["A", "A2", "B", "C1", "C2", "C3"];
    let sent = 0;

    for (const user of users) {
      const roles = JSON.parse(user.roles || "[]");
      const adminRoles = roles.filter((r) => ADMIN_ROLES.includes(r) && enabledRoles[r]);
      if (adminRoles.length === 0) continue;

      // Calcule le décompte pour chaque rôle, ignore ceux à 0
      const items = adminRoles
        .map((role) => ({
          role,
          label: ROLE_CONFIG[role].label,
          color: ROLE_CONFIG[role].color,
          count: countPendingForRole(role, user, roles, requests, workflowConfig),
        }))
        .filter((item) => item.count > 0);

      if (items.length === 0) continue; // Aucune demande → pas de courriel

      const totalCount = items.reduce((s, i) => s + i.count, 0);
      const fullEmail   = user.email.includes("@")
        ? user.email
        : `${user.email}@${emailDomain}`;

      const today = new Date().toLocaleDateString("fr-CA", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
      const tokens = { nom: user.name, total: String(totalCount), date: today };

      const subject = fillTokens(digestConfig.subjectTemplate, tokens);
      const html    = buildDigestHtml(items, appUrl, tokens, digestConfig);

      await sendEmail(fullEmail, subject, html);
      console.log(`[digest] → ${fullEmail} (${totalCount} demande${totalCount > 1 ? "s" : ""})`);
      sent++;
    }

    console.log(`[digest] Récapitulatif terminé : ${sent} courriel${sent !== 1 ? "s" : ""} envoyé${sent !== 1 ? "s" : ""}.`);
  } catch (err) {
    console.error("[digest] Erreur :", err.message);
  }
}

function scheduleMorningDigest() {
  // Tous les jours ouvrables (lundi à vendredi) à 7h30, heure de l'Est (Québec)
  cron.schedule("30 7 * * 1-5", () => {
    console.log("[digest] Démarrage du récapitulatif matinal…");
    runMorningDigest();
  }, { timezone: "America/Toronto" });

  console.log("[digest] Tâche planifiée : récapitulatif matinal à 7h30, du lundi au vendredi (heure de l'Est).");
}

module.exports = { scheduleMorningDigest, runMorningDigest, DEFAULT_DIGEST_EMAIL_CONFIG };
