const cron = require("node-cron");
const { PrismaClient } = require("@prisma/client");
const { sendEmail, buildDigestHtml } = require("../services/emailService");

const prisma = new PrismaClient();

const ROLE_CONFIG = {
  A:  { label: "Approbateur",         color: "#0284c7" },
  B:  { label: "Vérificateur",        color: "#7c3aed" },
  C1: { label: "Agent administratif", color: "#ea580c" },
  C2: { label: "Magasinier",          color: "#0891b2" },
  C3: { label: "Concierge",           color: "#16a34a" },
};

// Renvoie le nombre de demandes en attente pour un rôle donné
function countPendingForRole(role, user, roles, requests) {
  const isAdmin = roles.includes("D");

  switch (role) {
    case "A":
      return requests.filter((r) => {
        if (r.status !== "soumise") return false;
        if (!["achat", "activite"].includes(r.type)) return false;
        if (isAdmin) return true;
        try {
          const fd = JSON.parse(r.formData || "{}");
          // Visible si aucune direction assignée OU direction correspond au nom de l'approbateur
          return !fd.directionResponsable || fd.directionResponsable === user.name;
        } catch {
          return true;
        }
      }).length;

    case "B":
      return requests.filter((r) => r.status === "acceptee").length;

    case "C1":
      return requests.filter((r) =>
        ["validee", "commandee", "partiellement_traitee"].includes(r.status) &&
        ["achat", "activite"].includes(r.type)
      ).length;

    case "C2":
      return requests.filter((r) =>
        (["validee", "commandee", "partiellement_traitee"].includes(r.status) && r.type === "achat") ||
        (r.status === "validee_C2" && r.type === "requisition")
      ).length;

    case "C3":
      return requests.filter((r) =>
        r.status === "validee_C3" && r.type === "requisition"
      ).length;

    default:
      return 0;
  }
}

async function runMorningDigest() {
  try {
    const [users, requests] = await Promise.all([
      prisma.user.findMany(),
      prisma.request.findMany(),
    ]);

    const appUrl = process.env.CLIENT_URL || "http://localhost:5173";
    const emailDomain = process.env.EMAIL_DOMAIN || "csslaval.gouv.qc.ca";
    const ADMIN_ROLES = ["A", "B", "C1", "C2", "C3"];
    let sent = 0;

    for (const user of users) {
      const roles = JSON.parse(user.roles || "[]");
      const adminRoles = roles.filter((r) => ADMIN_ROLES.includes(r));
      if (adminRoles.length === 0) continue;

      // Calcule le décompte pour chaque rôle, ignore ceux à 0
      const items = adminRoles
        .map((role) => ({
          role,
          label: ROLE_CONFIG[role].label,
          color: ROLE_CONFIG[role].color,
          count: countPendingForRole(role, user, roles, requests),
        }))
        .filter((item) => item.count > 0);

      if (items.length === 0) continue; // Aucune demande → pas de courriel

      const totalCount = items.reduce((s, i) => s + i.count, 0);
      const fullEmail   = user.email.includes("@")
        ? user.email
        : `${user.email}@${emailDomain}`;

      const subject = `DLC — ${totalCount} demande${totalCount > 1 ? "s" : ""} en attente · ${new Date().toLocaleDateString("fr-CA")}`;
      const html    = buildDigestHtml(user.name, items, appUrl);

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
  // Tous les jours à 7h30, heure de l'Est (Québec)
  cron.schedule("30 7 * * *", () => {
    console.log("[digest] Démarrage du récapitulatif matinal…");
    runMorningDigest();
  }, { timezone: "America/Toronto" });

  console.log("[digest] Tâche planifiée : récapitulatif matinal à 7h30 (heure de l'Est).");
}

module.exports = { scheduleMorningDigest, runMorningDigest };
