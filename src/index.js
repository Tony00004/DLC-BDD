require("dotenv").config();
const express = require("express");
const cors    = require("cors");

const requestsRouter = require("./routes/requests");
const usersRouter    = require("./routes/users");
const settingsRouter = require("./routes/settings");
const errorHandler   = require("./middleware/errorHandler");
const { scheduleNotifications } = require("./jobs/notificationScheduler");

const app  = express();
const PORT = process.env.PORT || 3001;

// Middlewares
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || "*" }));
app.use(express.json());

// Routes
app.use("/api/requests", requestsRouter);
app.use("/api/users",    usersRouter);
app.use("/api/settings", settingsRouter);

// Santé
app.get("/api/health", (_req, res) => res.json({ status: "ok", timestamp: new Date().toISOString() }));

// Gestion des erreurs
app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`DLC API démarrée sur http://localhost:${PORT}`);
  scheduleNotifications();
});
