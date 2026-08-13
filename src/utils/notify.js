// ─── Notifications par courriel (immédiates + demandeur) ─────────────────────
// Logique partagée entre routes/requests.js (déclenchement immédiat après une
// action) et jobs/notificationScheduler.js (récapitulatifs groupés 1×/2× par
// jour). Toute la configuration provient du Setting "notificationConfig",
// modifiable par l'administrateur (voir AdminView.jsx côté frontend).
const { PrismaClient } = require("@prisma/client");
const { getApprovalStages, isPendingForRole, isPendingC1, isPendingC2, isPendingC3 } = require("./workflow");
const { sendEmail, buildNotificationHtml } = require("../services/emailService");

const prisma = new PrismaClient();

const ROLE_LABELS = {
  A: "Approbateur", A2: "Approbateur +", B: "Vérificateur",
  C1: "Agent administratif", C2: "Magasinier", C3: "Concierge",
  C1_ACHAT: "Agent administratif — Achat", C1_ACTIVITE: "Agent administratif — Activités",
};

const STATUS_LABELS = {
  soumise: "Soumise", acceptee: "Approuvée", acceptee2: "Approuvée (Approbateur +)", validee: "Vérifiée",
  commandee: "En commande", partiellement_traitee: "Partiellement reçue", traitee: "Traitée",
  refusee: "Refusée", annulee: "Annulée",
  validee_C2: "Attribuée au Magasinier", validee_C3: "Attribuée au Concierge",
};

const DEFAULT_TEMPLATE = {
  subjectTemplate:  "DLC — {{titre}}",
  greetingTemplate: "Bonjour {{nom}},",
  introTemplate:    "La demande « {{titre}} » est maintenant : {{statut}}.",
  footerTemplate:   "Ce courriel est généré automatiquement par le système DLC. Pour ne plus recevoir ces notifications, contactez votre administrateur.",
};

const DEFAULT_NOTIFICATION_CONFIG = {
  requester: { mode: "each_stage" },
  roles: {
    A:  { enabled: true, mode: "immediate", time1: "07:30", time2: "13:00" },
    A2: { enabled: true, mode: "immediate", time1: "07:30", time2: "13:00" },
    B:  { enabled: true, mode: "immediate", time1: "07:30", time2: "13:00" },
    C1: { enabled: true, mode: "immediate", time1: "07:30", time2: "13:00" },
    C2: { enabled: true, mode: "immediate", time1: "07:30", time2: "13:00" },
    C3: { enabled: true, mode: "immediate", time1: "07:30", time2: "13:00" },
  },
  templates: {
    requester:         { ...DEFAULT_TEMPLATE },
    approverImmediate: { ...DEFAULT_TEMPLATE, introTemplate: "Une demande nécessite votre attention : « {{titre}} » ({{role}})." },
    approverDigest: {
      subjectTemplate:  "DLC — {{total}} demande(s) en attente · {{date}}",
      greetingTemplate: "Bonjour {{nom}},",
      introTemplate:    "Voici votre récapitulatif pour le {{date}}.",
      footerTemplate:   "Ce courriel est généré automatiquement par le système DLC. Pour ne plus recevoir ces notifications, contactez votre administrateur.",
    },
  },
};

function fillTokens(template, tokens) {
  return String(template || "").replace(/\{\{(\w+)\}\}/g, (m, key) => (key in tokens ? tokens[key] : m));
}

function statusLabel(type, status, workflowConfig) {
  const stage = getApprovalStages(type, workflowConfig).find((s) => s.id === status);
  if (stage && stage.label) return stage.label;
  return STATUS_LABELS[status] || status;
}

function todayLabel() {
  return new Date().toLocaleDateString("fr-CA", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

function emailFor(user, emailDomain) {
  return user.email.includes("@") ? user.email : `${user.email}@${emailDomain}`;
}

// Charge notificationConfig, avec migration transparente depuis l'ancien
// digestEmailConfig (le comportement historique — un envoi quotidien fixe —
// devient le mode "daily1" à l'heure par défaut pour chaque rôle actif).
async function loadNotificationConfig() {
  const [configSetting, legacySetting] = await Promise.all([
    prisma.setting.findUnique({ where: { key: "notificationConfig" } }),
    prisma.setting.findUnique({ where: { key: "digestEmailConfig" } }),
  ]);

  const base = JSON.parse(JSON.stringify(DEFAULT_NOTIFICATION_CONFIG));

  if (configSetting) {
    const parsed = JSON.parse(configSetting.value);
    return {
      requester: { ...base.requester, ...(parsed.requester || {}) },
      roles: Object.fromEntries(Object.keys(base.roles).map((r) => [r, { ...base.roles[r], ...((parsed.roles || {})[r] || {}) }])),
      templates: {
        requester:         { ...base.templates.requester, ...((parsed.templates || {}).requester || {}) },
        approverImmediate: { ...base.templates.approverImmediate, ...((parsed.templates || {}).approverImmediate || {}) },
        approverDigest:    { ...base.templates.approverDigest, ...((parsed.templates || {}).approverDigest || {}) },
      },
    };
  }

  if (legacySetting) {
    const old = JSON.parse(legacySetting.value);
    for (const r of Object.keys(base.roles)) {
      base.roles[r].enabled = old.enabledRoles ? old.enabledRoles[r] !== false : true;
      base.roles[r].mode = "daily1"; // comportement historique : un seul envoi quotidien fixe
    }
    base.templates.approverDigest = {
      subjectTemplate:  old.subjectTemplate  || base.templates.approverDigest.subjectTemplate,
      greetingTemplate: old.greetingTemplate || base.templates.approverDigest.greetingTemplate,
      introTemplate:    old.introTemplate    || base.templates.approverDigest.introTemplate,
      footerTemplate:   old.footerTemplate   || base.templates.approverDigest.footerTemplate,
    };
    return base;
  }

  return base;
}

// Utilisateurs du rôle donné concernés par CETTE demande. Pour le rôle A,
// reprend le filtre par direction responsable déjà utilisé côté récapitulatif :
// seule la direction assignée (ou tous les A si aucune direction n'est encore
// assignée, ou les administrateurs) est notifiée.
//
// Le rôle C1 (agent administratif) peut être limité à un seul type de demande
// (achat de matériel et/ou activités et sorties) — voir AdminView.jsx. Un compte
// avec le rôle générique "C1" (jamais reconfiguré) reste notifié pour les deux types.
function usersForRole(role, request, users) {
  const matches = users.filter((u) => {
    const roles = JSON.parse(u.roles || "[]");
    if (role === "C1") {
      return roles.includes("C1") || roles.includes("C1_" + String(request.type).toUpperCase());
    }
    return roles.includes(role);
  });
  if (role !== "A") return matches;
  const directionResponsable = request.formData && request.formData.directionResponsable;
  if (!directionResponsable) return matches;
  return matches.filter((u) => {
    const roles = JSON.parse(u.roles || "[]");
    return roles.includes("D") || u.name === directionResponsable;
  });
}

// Rôle désormais en attente pour cette demande, après la transition vers newStatus.
function pendingRoleFor(request, newStatus, workflowConfig) {
  const projected = { ...request, status: newStatus };
  const roleOrder = ["A", "A2", "B"];
  for (const role of roleOrder) {
    if (isPendingForRole(projected, role, workflowConfig)) return role;
  }
  if (isPendingC1(projected, workflowConfig)) return "C1";
  if (isPendingC2(projected, workflowConfig)) return "C2";
  if (isPendingC3(projected)) return "C3";
  return null;
}

// Notification immédiate au rôle qui vient de recevoir la demande, si ce rôle
// est actif et configuré en mode "immediate".
async function sendImmediateIfNeeded(request, newStatus, users, config, workflowConfig) {
  const role = pendingRoleFor(request, newStatus, workflowConfig);
  if (!role) return;

  const roleCfg = config.roles[role];
  if (!roleCfg || !roleCfg.enabled || roleCfg.mode !== "immediate") return;

  const recipients = usersForRole(role, request, users);
  if (recipients.length === 0) return;

  const appUrl = process.env.CLIENT_URL || "http://localhost:5173";
  const emailDomain = process.env.EMAIL_DOMAIN || "csslaval.gouv.qc.ca";
  const date = todayLabel();

  for (const user of recipients) {
    const tokens = { nom: user.name, titre: request.title, role: ROLE_LABELS[role], date };
    const subject = fillTokens(config.templates.approverImmediate.subjectTemplate, tokens);
    const html = buildNotificationHtml(appUrl, tokens, config.templates.approverImmediate);
    try {
      await sendEmail(emailFor(user, emailDomain), subject, html);
      console.log(`[notify] immédiat → ${emailFor(user, emailDomain)} (${role})`);
    } catch (err) {
      console.error(`[notify] échec envoi immédiat à ${user.email} :`, err.message);
    }
  }
}

// Notification au demandeur ou à la demandeuse, selon le mode configuré :
// "each_stage" → à chaque transition ; "after_verification" → seulement en
// franchissant l'étape du Vérificateur (rôle B) ; "never" → jamais.
async function sendRequesterIfNeeded(request, newStatus, workflowConfig, config) {
  const mode = (config.requester && config.requester.mode) || "each_stage";
  if (mode === "never") return;
  if (mode === "after_verification") {
    const stages = getApprovalStages(request.type, workflowConfig);
    const crossedVerification = stages.some((s) => s.id === newStatus && s.role === "B");
    if (!crossedVerification) return;
  }

  const emailDomain = process.env.EMAIL_DOMAIN || "csslaval.gouv.qc.ca";
  const rawEmail = request.formData && request.formData.courriel;
  if (!rawEmail) return;
  const email = rawEmail.includes("@") ? rawEmail : `${rawEmail}@${emailDomain}`;
  const appUrl = process.env.CLIENT_URL || "http://localhost:5173";
  const date = todayLabel();

  const tokens = { nom: request.authorName, titre: request.title, statut: statusLabel(request.type, newStatus, workflowConfig), date };
  const subject = fillTokens(config.templates.requester.subjectTemplate, tokens);
  const html = buildNotificationHtml(appUrl, tokens, config.templates.requester);
  try {
    await sendEmail(email, subject, html);
    console.log(`[notify] demandeur → ${email} (${newStatus})`);
  } catch (err) {
    console.error(`[notify] échec envoi demandeur à ${email} :`, err.message);
  }
}

module.exports = {
  DEFAULT_NOTIFICATION_CONFIG,
  loadNotificationConfig,
  usersForRole,
  sendImmediateIfNeeded,
  sendRequesterIfNeeded,
  statusLabel,
  todayLabel,
  fillTokens,
  ROLE_LABELS,
};
