const { Router } = require("express");
const { PrismaClient } = require("@prisma/client");
const { loadNotificationConfig, sendImmediateIfNeeded, sendRequesterIfNeeded } = require("../utils/notify");

const router = Router();
const prisma = new PrismaClient();

// Utilitaire : calculer l'année scolaire d'une date (ex: "2025-2026")
function getSchoolYear(dateStr) {
  if (!dateStr) return "Inconnue";
  const date = new Date(dateStr);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  return month >= 7 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

// Sérialise un enregistrement Prisma vers le format attendu par le front-end
function serialize(req) {
  return {
    id:            req.id,
    type:          req.type,
    title:         req.title,
    status:        req.status,
    requestNumber: req.requestNumber || undefined,
    authorId:   req.authorId,
    authorName: req.authorName,
    date:       req.date,
    formData:   JSON.parse(req.formData),
    history:    (req.history || []).map((h) => ({
      status:       h.status,
      by:           h.by,
      date:         h.date,
      comment:      h.comment,
      adminComment: h.adminComment,
    })),
    createdAt:  req.createdAt,
    updatedAt:  req.updatedAt,
  };
}

// GET /api/requests
// Paramètres optionnels : ?type=achat&status=soumise&authorId=1&schoolYear=2025-2026
router.get("/", async (req, res, next) => {
  try {
    const { type, status, authorId, schoolYear } = req.query;
    const where = {};
    if (type)     where.type   = type;
    if (status)   where.status = status;
    if (authorId) where.authorId = Number(authorId);

    const requests = await prisma.request.findMany({
      where,
      include: { history: { orderBy: { createdAt: "asc" } } },
      orderBy: { createdAt: "desc" },
    });

    const result = requests.map(serialize);

    // Filtre côté application pour l'année scolaire (plus simple qu'une requête SQL)
    const filtered = schoolYear
      ? result.filter((r) => getSchoolYear(r.date) === schoolYear)
      : result;

    res.json(filtered);
  } catch (err) {
    next(err);
  }
});

// GET /api/requests/:id
router.get("/:id", async (req, res, next) => {
  try {
    const request = await prisma.request.findUnique({
      where: { id: Number(req.params.id) },
      include: { history: { orderBy: { createdAt: "asc" } } },
    });
    if (!request) return res.status(404).json({ error: "Demande introuvable" });
    res.json(serialize(request));
  } catch (err) {
    next(err);
  }
});

// POST /api/requests — soumettre une nouvelle demande
router.post("/", async (req, res, next) => {
  try {
    const { type, title, authorId, authorName, date, formData, status, historyComment, requestNumber } = req.body;
    if (!type || !title || !authorId || !authorName || !date || !formData) {
      return res.status(400).json({ error: "Champs obligatoires manquants" });
    }
    const today = new Date().toISOString().slice(0, 10);
    const initialStatus = status || "soumise";
    const request = await prisma.request.create({
      data: {
        type,
        title,
        status:        initialStatus,
        requestNumber: requestNumber || null,
        authorId:   Number(authorId),
        authorName,
        date,
        formData:   JSON.stringify(formData),
        history:    {
          create: {
            status:  initialStatus,
            by:      authorName,
            date:    today,
            comment: historyComment || "",
          },
        },
      },
      include: { history: true },
    });
    res.status(201).json(serialize(request));
  } catch (err) {
    next(err);
  }
});

// PATCH /api/requests/:id/action — changer le statut (approbation, refus, etc.)
router.patch("/:id/action", async (req, res, next) => {
  try {
    const { newStatus, comment, adminComment, by, updatedRows, numerosCommande } = req.body;
    if (!newStatus || !by) {
      return res.status(400).json({ error: "newStatus et by sont requis" });
    }
    const today = new Date().toISOString().slice(0, 10);
    const id = Number(req.params.id);

    // Prépare la mise à jour du formData si des lignes ou des numéros de commande sont fournis
    let formDataUpdate = undefined;
    if (updatedRows || numerosCommande) {
      const existing = await prisma.request.findUnique({ where: { id } });
      if (!existing) return res.status(404).json({ error: "Demande introuvable" });
      const fd = JSON.parse(existing.formData);
      if (updatedRows) fd._rows = updatedRows;
      if (numerosCommande) fd.numerosCommande = numerosCommande;
      formDataUpdate = JSON.stringify(fd);
    }

    const request = await prisma.request.update({
      where: { id },
      data: {
        status:   newStatus,
        ...(formDataUpdate ? { formData: formDataUpdate } : {}),
        history:  {
          create: {
            status:      newStatus,
            by,
            date:        today,
            comment:     comment      || "",
            adminComment: adminComment || "",
          },
        },
      },
      include: { history: { orderBy: { createdAt: "asc" } } },
    });
    const serialized = serialize(request);
    res.json(serialized);

    // Notifications par courriel — envoyées après la réponse HTTP pour ne pas
    // ralentir l'action ; les erreurs d'envoi sont seulement journalisées.
    notifyAfterAction(serialized, newStatus).catch((err) => console.error("[notify] erreur :", err.message));
  } catch (err) {
    if (err.code === "P2025") return res.status(404).json({ error: "Demande introuvable" });
    next(err);
  }
});

async function notifyAfterAction(request, newStatus) {
  const [users, workflowSetting, config] = await Promise.all([
    prisma.user.findMany(),
    prisma.setting.findUnique({ where: { key: "workflowConfig" } }),
    loadNotificationConfig(),
  ]);
  const workflowConfig = workflowSetting ? JSON.parse(workflowSetting.value) : undefined;

  await Promise.all([
    sendImmediateIfNeeded(request, newStatus, users, config, workflowConfig),
    sendRequesterIfNeeded(request, newStatus, workflowConfig, config),
  ]);
}

// PATCH /api/requests/:id/items — mettre à jour les items (commandé / reçu) sans changer le statut
router.patch("/:id/items", async (req, res, next) => {
  try {
    const { updatedRows } = req.body;
    if (!Array.isArray(updatedRows)) {
      return res.status(400).json({ error: "updatedRows doit être un tableau" });
    }
    const id = Number(req.params.id);
    const existing = await prisma.request.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Demande introuvable" });

    const fd = JSON.parse(existing.formData);
    fd._rows = updatedRows;

    const request = await prisma.request.update({
      where: { id },
      data:  { formData: JSON.stringify(fd) },
      include: { history: { orderBy: { createdAt: "asc" } } },
    });
    res.json(serialize(request));
  } catch (err) {
    next(err);
  }
});

// PUT /api/requests/:id — sauvegarder les modifications du formulaire (édition)
router.put("/:id", async (req, res, next) => {
  try {
    const { title, formData } = req.body;
    if (!formData) return res.status(400).json({ error: "formData requis" });
    const request = await prisma.request.update({
      where: { id: Number(req.params.id) },
      data:  {
        ...(title ? { title } : {}),
        formData: JSON.stringify(formData),
      },
      include: { history: { orderBy: { createdAt: "asc" } } },
    });
    res.json(serialize(request));
  } catch (err) {
    if (err.code === "P2025") return res.status(404).json({ error: "Demande introuvable" });
    next(err);
  }
});

// DELETE /api/requests/:id
router.delete("/:id", async (req, res, next) => {
  try {
    await prisma.request.delete({ where: { id: Number(req.params.id) } });
    res.json({ message: "Demande supprimée" });
  } catch (err) {
    if (err.code === "P2025") return res.status(404).json({ error: "Demande introuvable" });
    next(err);
  }
});

// DELETE /api/requests/school-year/:year — supprimer toutes les demandes d'une année scolaire
// Note : SQLite ne supporte pas les fonctions de date avancées — on charge et filtre en JS
router.delete("/school-year/:year", async (req, res, next) => {
  try {
    const year = req.params.year;
    const all = await prisma.request.findMany({ select: { id: true, date: true } });
    const toDelete = all.filter((r) => getSchoolYear(r.date) === year).map((r) => r.id);
    if (toDelete.length === 0) {
      return res.json({ deleted: 0, message: "Aucune demande pour cette année scolaire" });
    }
    await prisma.request.deleteMany({ where: { id: { in: toDelete } } });
    res.json({ deleted: toDelete.length, message: `${toDelete.length} demande(s) supprimée(s)` });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
