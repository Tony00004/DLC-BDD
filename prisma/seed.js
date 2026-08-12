const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const prisma = new PrismaClient();
const SALT_ROUNDS = 10;

const USERS = [
  { id: 1,  name: "Mario Dumont",    email: "mdupont",   password: "1234",  roles: JSON.stringify([]) },
  { id: 2,  name: "Jean Martin",     email: "jmartin",   password: "1234",  roles: JSON.stringify(["A"]) },
  { id: 8,  name: "Pierre Lefebvre", email: "plefebvre", password: "1234",  roles: JSON.stringify(["A"]) },
  { id: 3,  name: "Sophie Bernard",  email: "sbernard",  password: "1234",  roles: JSON.stringify(["B", "D"]) },
  { id: 4,  name: "Luc Tremblay",    email: "ltremblay", password: "1234",  roles: JSON.stringify(["C1"]) },
  { id: 6,  name: "Paula Gagnon",    email: "pgagnon",   password: "1234",  roles: JSON.stringify(["C2"]) },
  { id: 7,  name: "Michel Caron",    email: "mcaron",    password: "1234",  roles: JSON.stringify(["C3"]) },
  { id: 5,  name: "Admin Système",   email: "admin",     password: "admin", roles: JSON.stringify(["D", "A", "B", "C1", "C2", "C3"]) },
];

const DEFAULT_SETTINGS = [
  {
    key: "activeForms",
    value: JSON.stringify({ achat: true, activite: true, requisition: true }),
  },
  {
    key: "statusDefinitions",
    value: JSON.stringify({
      soumise:               "Demande envoyée à la direction répondante",
      acceptee:              "Demande acceptée par votre direction répondante et envoyée à la gestionnaire administrative",
      validee:               "Demande acceptée par la gestionnaire administrative et en attente d'être traitée par l'agent administratif",
      commandee:             "Articles commandés — en attente de réception",
      partiellement_traitee: "Certains articles ont été reçus — la demande est en attente de réception complète",
      traitee:               "Demande terminée",
      refusee:               "Demande refusée par la direction ou la gestionnaire administrative",
      annulee:               "Demande annulée par le demandeur ou la demandeuse",
    }),
  },
  {
    key: "approbateurRules",
    value: JSON.stringify([
      { id: 1, approbateurId: 2, matieres: [], niveaux: ["Accueil", "Année transitoire (AT)", "S1", "S2", "S3", "Soutien à l'apprentissage (SA)", "Soutien à l'autonomie et la socialisation (SAS)"] },
      { id: 2, approbateurId: 8, matieres: [], niveaux: ["S4", "S5", "EMS", "Pré-DÉP"] },
    ]),
  },
  {
    key: "niveauxList",
    value: JSON.stringify(["Accueil","Année transitoire (AT)","EMS","Pré-DÉP","S1","S2","S3","S4","S5","Soutien à l'apprentissage (SA)","Soutien à l'autonomie et la socialisation (SAS)","Autre","Non applicable"]),
  },
  {
    key: "matieresList",
    value: JSON.stringify(["Accueil","Adaptation scolaire","Anglais","Arts","Culture et citoyenneté québécoise (CCQ)","Éducation physique","Français","Mathématiques","Science","Univers social / Histoire","Non applicable","Autre"]),
  },
  {
    key: "serviceTypes",
    value: JSON.stringify(["Déménagement de local","Entretien et réparation","Fournitures de bureau","Installation d'équipement","Nettoyage spécial","Travaux d'aménagement","Autres (précisez)"]),
  },
  {
    key: "notificationConfig",
    value: JSON.stringify({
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
        requester: {
          subjectTemplate:  "DLC — {{titre}}",
          greetingTemplate: "Bonjour {{nom}},",
          introTemplate:    "La demande « {{titre}} » est maintenant : {{statut}}.",
          footerTemplate:   "Ce courriel est généré automatiquement par le système DLC. Pour ne plus recevoir ces notifications, contactez votre administrateur.",
        },
        approverImmediate: {
          subjectTemplate:  "DLC — {{titre}}",
          greetingTemplate: "Bonjour {{nom}},",
          introTemplate:    "Une demande nécessite votre attention : « {{titre}} » ({{role}}).",
          footerTemplate:   "Ce courriel est généré automatiquement par le système DLC. Pour ne plus recevoir ces notifications, contactez votre administrateur.",
        },
        approverDigest: {
          subjectTemplate:  "DLC — {{total}} demande(s) en attente · {{date}}",
          greetingTemplate: "Bonjour {{nom}},",
          introTemplate:    "Voici votre récapitulatif pour le {{date}}.",
          footerTemplate:   "Ce courriel est généré automatiquement par le système DLC. Pour ne plus recevoir ces notifications, contactez votre administrateur.",
        },
      },
    }),
  },
];

async function main() {
  console.log("Initialisation de la base de données…");

  for (const u of USERS) {
    const hashed = { ...u, password: await bcrypt.hash(u.password, SALT_ROUNDS) };
    await prisma.user.upsert({ where: { email: u.email }, update: {}, create: hashed });
  }
  console.log(`${USERS.length} utilisateurs créés.`);

  for (const s of DEFAULT_SETTINGS) {
    await prisma.setting.upsert({ where: { key: s.key }, update: {}, create: s });
  }
  console.log(`${DEFAULT_SETTINGS.length} paramètres initialisés.`);

  console.log("Base de données prête.");
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
