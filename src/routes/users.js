const { Router } = require("express");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");

const router = Router();
const prisma = new PrismaClient();
const SALT_ROUNDS = 10;

function serialize(u) {
  return { ...u, roles: JSON.parse(u.roles) };
}

// GET /api/users
router.get("/", async (req, res, next) => {
  try {
    const users = await prisma.user.findMany({ orderBy: { name: "asc" } });
    res.json(users.map(serialize));
  } catch (err) {
    next(err);
  }
});

// POST /api/users/login — authentification simple
router.post("/login", async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: "Identifiants requis" });
    }
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ error: "Identifiants incorrects" });
    }
    res.json(serialize(user));
  } catch (err) {
    next(err);
  }
});

// POST /api/users — créer un utilisateur
router.post("/", async (req, res, next) => {
  try {
    const { name, email, password, roles = [] } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: "name, email et password sont requis" });
    }
    const hashed = await bcrypt.hash(password, SALT_ROUNDS);
    const user = await prisma.user.create({
      data: { name, email, password: hashed, roles: JSON.stringify(roles) },
    });
    res.status(201).json(serialize(user));
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ error: "Cet identifiant courriel est déjà utilisé" });
    next(err);
  }
});

// PATCH /api/users/:id/roles — mettre à jour les rôles d'un utilisateur
router.patch("/:id/roles", async (req, res, next) => {
  try {
    const { roles } = req.body;
    if (!Array.isArray(roles)) return res.status(400).json({ error: "roles doit être un tableau" });
    const user = await prisma.user.update({
      where: { id: Number(req.params.id) },
      data:  { roles: JSON.stringify(roles) },
    });
    res.json(serialize(user));
  } catch (err) {
    if (err.code === "P2025") return res.status(404).json({ error: "Utilisateur introuvable" });
    next(err);
  }
});

// DELETE /api/users/:id
router.delete("/:id", async (req, res, next) => {
  try {
    await prisma.user.delete({ where: { id: Number(req.params.id) } });
    res.json({ message: "Utilisateur supprimé" });
  } catch (err) {
    if (err.code === "P2025") return res.status(404).json({ error: "Utilisateur introuvable" });
    next(err);
  }
});

module.exports = router;
