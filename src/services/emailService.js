// Envoi de courriels via l'API Microsoft Graph (OAuth2 — client credentials flow)
// Aucun package externe : utilise le fetch intégré à Node 18+

async function getAccessToken() {
  const tenantId     = process.env.AZURE_TENANT_ID;
  const clientId     = process.env.AZURE_CLIENT_ID;
  const clientSecret = process.env.AZURE_CLIENT_SECRET;

  if (!tenantId || !clientId || !clientSecret) {
    throw new Error(
      "Variables Azure manquantes dans .env (AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET)"
    );
  }

  const res = await fetch(
    `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
    {
      method:  "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body:    new URLSearchParams({
        grant_type:    "client_credentials",
        client_id:     clientId,
        client_secret: clientSecret,
        scope:         "https://graph.microsoft.com/.default",
      }).toString(),
    }
  );

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Authentification Azure échouée : ${body}`);
  }

  const data = await res.json();
  return data.access_token;
}

async function sendEmail(to, subject, html) {
  const sender = process.env.MAIL_SENDER;
  if (!sender) throw new Error("Variable MAIL_SENDER manquante dans .env");

  const token = await getAccessToken();

  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}/sendMail`,
    {
      method:  "POST",
      headers: {
        Authorization:  `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          subject,
          body:         { contentType: "HTML", content: html },
          toRecipients: [{ emailAddress: { address: to } }],
        },
        saveToSentItems: false,
      }),
    }
  );

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Graph API — envoi échoué (${res.status}) : ${body}`);
  }
}

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fillTokensHtml(template, tokens) {
  return String(template || "").replace(/\{\{(\w+)\}\}/g, (m, key) => (key in tokens ? escapeHtml(tokens[key]) : m));
}

// Gabarit visuel commun à tous les courriels DLC (en-tête bleu marine, bandeau
// de date, bouton CTA, pied de page) — seul le contenu du corps change.
function emailShell({ dateLabel, bodyHtml, footer }) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>DLC</title>
</head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6;min-height:100vh;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:580px;">

          <!-- En-tête -->
          <tr>
            <td style="background:#04043C;border-radius:10px 10px 0 0;padding:28px 36px;text-align:center;">
              <div style="font-size:30px;font-weight:700;color:#fff;letter-spacing:0.12em;margin-bottom:4px;">DLC</div>
              <div style="font-size:13px;color:rgba(255,255,255,0.70);letter-spacing:0.04em;">Demandes Locales Centralis&eacute;es</div>
              <div style="font-size:11px;color:rgba(255,255,255,0.40);margin-top:6px;">CSS Laval &mdash; &Eacute;cole de la Crois&eacute;e</div>
            </td>
          </tr>

          <!-- Bandeau date -->
          <tr>
            <td style="background:#008c4a;padding:8px 36px;text-align:center;">
              <span style="font-size:12px;color:rgba(255,255,255,0.90);text-transform:capitalize;">${dateLabel}</span>
            </td>
          </tr>

          <!-- Corps -->
          <tr>
            <td style="background:#fff;padding:32px 36px;border-left:1px solid #e5e7eb;border-right:1px solid #e5e7eb;">
              ${bodyHtml}
            </td>
          </tr>

          <!-- Pied de page -->
          <tr>
            <td style="background:#f9fafb;border:1px solid #e5e7eb;border-top:none;
                       border-radius:0 0 10px 10px;padding:16px 36px;text-align:center;">
              <p style="font-size:11px;color:#9ca3af;margin:0;line-height:1.6;">
                ${footer}
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function ctaButtonHtml(appUrl) {
  return `
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
      <tr>
        <td align="center">
          <a href="${appUrl}"
             style="display:inline-block;background:#008c4a;color:#fff;font-size:15px;
                    font-weight:700;text-decoration:none;padding:14px 40px;
                    border-radius:6px;letter-spacing:0.03em;">
            Acc&eacute;der &agrave; l&apos;application &rarr;
          </a>
        </td>
      </tr>
    </table>`;
}

// Récapitulatif groupé (1×/jour, 2×/jour) — un décompte de demandes en attente par rôle.
function buildDigestHtml(items, appUrl, tokens, textConfig) {
  const totalCount = items.reduce((s, i) => s + i.count, 0);
  const greeting = fillTokensHtml(textConfig.greetingTemplate, tokens);
  const intro    = fillTokensHtml(textConfig.introTemplate, tokens);
  const footer   = fillTokensHtml(textConfig.footerTemplate, tokens);

  const itemsHtml = items.map((item) => `
    <tr>
      <td style="padding:0 0 12px 0;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0"
               style="border-left:4px solid ${item.color};background:#f9fafb;border-radius:0 6px 6px 0;">
          <tr>
            <td style="padding:14px 18px;">
              <div style="font-size:12px;font-weight:700;color:${item.color};
                          text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px;">
                ${item.label}
              </div>
              <div style="font-size:22px;font-weight:700;color:#111827;line-height:1.2;">
                ${item.count}&nbsp;<span style="font-size:15px;font-weight:400;color:#6b7280;">
                  demande${item.count > 1 ? "s" : ""} en attente
                </span>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  `).join("");

  const bodyHtml = `
    <p style="font-size:15px;color:#1f2937;margin:0 0 4px 0;">${greeting}</p>
    <p style="font-size:13px;color:#6b7280;margin:0 0 24px 0;">${intro}</p>

    <table width="100%" cellpadding="0" cellspacing="0" border="0"
           style="background:#04043C;border-radius:8px;margin-bottom:24px;">
      <tr>
        <td style="padding:22px 28px;text-align:center;">
          <div style="font-size:48px;font-weight:700;color:#fff;line-height:1;">${totalCount}</div>
          <div style="font-size:13px;color:rgba(255,255,255,0.70);margin-top:6px;">
            demande${totalCount > 1 ? "s" : ""} en attente de votre implication
          </div>
        </td>
      </tr>
    </table>

    <table width="100%" cellpadding="0" cellspacing="0" border="0">${itemsHtml}</table>
    ${ctaButtonHtml(appUrl)}
  `;

  return emailShell({ dateLabel: tokens.date, bodyHtml, footer });
}

// Notification immédiate (une seule demande) — envoyée au demandeur ou à un
// rôle du parcours dès qu'une demande lui parvient, selon la cadence configurée.
function buildNotificationHtml(appUrl, tokens, textConfig) {
  const greeting = fillTokensHtml(textConfig.greetingTemplate, tokens);
  const intro    = fillTokensHtml(textConfig.introTemplate, tokens);
  const footer   = fillTokensHtml(textConfig.footerTemplate, tokens);

  const bodyHtml = `
    <p style="font-size:15px;color:#1f2937;margin:0 0 4px 0;">${greeting}</p>
    <p style="font-size:14px;color:#374151;margin:0 0 4px 0;line-height:1.6;">${intro}</p>
    ${ctaButtonHtml(appUrl)}
  `;

  return emailShell({ dateLabel: tokens.date, bodyHtml, footer });
}

module.exports = { sendEmail, buildDigestHtml, buildNotificationHtml };
