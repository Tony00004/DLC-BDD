const { Router } = require("express");
const { PrismaClient } = require("@prisma/client");

const router = Router();
const prisma = new PrismaClient();

// GET /api/settings — retourner tous les paramètres (valeurs désérialisées)
router.get("/", async (req, res, next) => {
  try {
    const rows = await prisma.setting.findMany();
    const result = {};
    for (const row of rows) {
      try { result[row.key] = JSON.parse(row.value); }
      catch { result[row.key] = row.value; }
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/settings/:key — retourner un seul paramètre
router.get("/:key", async (req, res, next) => {
  try {
    const row = await prisma.setting.findUnique({ where: { key: req.params.key } });
    if (!row) return res.status(404).json({ error: "Paramètre introuvable" });
    let value;
    try { value = JSON.parse(row.value); } catch { value = row.value; }
    res.json({ key: row.key, value });
  } catch (err) {
    next(err);
  }
});

// PUT /api/settings/:key — créer ou mettre à jour un paramètre
router.put("/:key", async (req, res, next) => {
  try {
    const { value } = req.body;
    if (value === undefined) return res.status(400).json({ error: "value est requis" });
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    const row = await prisma.setting.upsert({
      where:  { key: req.params.key },
      update: { value: serialized },
      create: { key: req.params.key, value: serialized },
    });
    let parsed;
    try { parsed = JSON.parse(row.value); } catch { parsed = row.value; }
    res.json({ key: row.key, value: parsed });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/settings — mettre à jour plusieurs paramètres en une seule requête
router.patch("/", async (req, res, next) => {
  try {
    const updates = req.body; // { key: value, ... }
    if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
      return res.status(400).json({ error: "Le corps doit être un objet { clé: valeur }" });
    }
    const results = {};
    for (const [key, value] of Object.entries(updates)) {
      const serialized = typeof value === "string" ? value : JSON.stringify(value);
      const row = await prisma.setting.upsert({
        where:  { key },
        update: { value: serialized },
        create: { key,  value: serialized },
      });
      try { results[key] = JSON.parse(row.value); } catch { results[key] = row.value; }
    }
    res.json(results);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
