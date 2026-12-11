const { Pool, types } = require("pg");
require("dotenv").config();

// DATE columns are calendar days. Returning them as Date objects shifts the
// day when the process timezone is ahead of UTC (2026-12-08 → 2026-12-07T22:00:00.000Z).
types.setTypeParser(1082, (value) => value);

const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: parseInt(process.env.DB_PORT) || 5432,
  database: process.env.DB_NAME || "muganga_sacco",
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

pool.on("connect", () => {
  if (process.env.NODE_ENV !== "test") {
    console.log("✅ PostgreSQL connected");
  }
});

pool.on("error", (err) => {
  console.error("❌ PostgreSQL error:", err.message);
});

const query = (text, params) => pool.query(text, params);

const getClient = () => pool.connect();

module.exports = { query, getClient, pool };
