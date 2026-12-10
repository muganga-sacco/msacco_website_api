const router = require("express").Router();
const { body } = require("express-validator");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const ctrl = require("../controllers/careers.controller");
const { protect, hrOrAdmin, editorHrOrAdmin } = require("../middleware/auth");
const { validate } = require("../middleware/errorHandler");

// ─── file upload (applications) ───────────────────────────────────────────────
const appStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, "..", "..", "uploads");
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `app-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  },
});
const appUpload = multer({
  storage: appStorage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === "professional_cert") {
      if (ext === ".pdf") return cb(null, true);
      return cb(new Error("Professional qualification certificates must be PDF files"));
    }
    const allowed = [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".png", ".jpg", ".jpeg"];
    if (allowed.includes(ext)) return cb(null, true);
    cb(new Error(`File type ${ext} not allowed`));
  },
});

// ─── application routes (must come before /:id) ───────────────────────────────
router.get(   "/applications",          protect, editorHrOrAdmin, ctrl.getApplications);
router.get(   "/applications/:id",      protect, editorHrOrAdmin, ctrl.getApplication);
router.patch( "/applications/:id/read", protect, editorHrOrAdmin, ctrl.markApplicationRead);
router.delete("/applications/:id",      protect, hrOrAdmin,       ctrl.removeApplication);

// ─── public ───────────────────────────────────────────────────────────────────
router.get("/",    ctrl.getAll);
router.get("/:id", ctrl.getOne);

router.post("/apply", (req, res, next) => {
  appUpload.fields([
    { name: "id_copy",          maxCount: 1 },
    { name: "cv",               maxCount: 1 },
    { name: "academic_paper",   maxCount: 1 },
    { name: "professional_cert", maxCount: 10 },
    { name: "cover_letter",     maxCount: 1 },
    { name: "other_documents",  maxCount: 1 },
  ])(req, res, err => {
    if (err instanceof multer.MulterError) return res.status(400).json({ success: false, message: err.message });
    if (err)                               return res.status(400).json({ success: false, message: err.message });
    next();
  });
}, ctrl.apply);

// ─── protected (admin / editor / HR) ─────────────────────────────────────────
router.post("/", protect, editorHrOrAdmin, [
  body("notice_number").trim().notEmpty().withMessage("Notice number is required"),
  body("notice").optional({ nullable: true }).isString().withMessage("notice must be text"),
  body("department").optional({ nullable: true }).isString().withMessage("department must be text"),
  body("responsibility_groups").optional().isArray().withMessage("responsibility_groups must be an array"),
  body("position_title").trim().notEmpty().withMessage("Position title is required"),
  body("employment_period").trim().notEmpty().withMessage("Employment period is required"),
  body("staff_count").optional({ nullable: true }).isInt({ min: 1 }).withMessage("staff_count must be a positive integer"),
  body("deadline").optional({ nullable: true }).isDate().withMessage("Invalid deadline date"),
  body("publication_date").optional({ nullable: true }).isDate().withMessage("Invalid publication date"),
  body("status").optional().isIn(["active", "inactive", "draft"]).withMessage("Invalid status"),
  body("locations").optional().isArray().withMessage("locations must be an array"),
  body("locations.*.area_name").if(body("locations").exists()).trim().notEmpty().withMessage("Each location must have an area_name"),
  body("responsibilities").optional().isArray().withMessage("responsibilities must be an array"),
  body("goals").optional().isArray().withMessage("goals must be an array"),
  body("skills").optional().isArray().withMessage("skills must be an array"),
  body("requirements").optional().isArray().withMessage("requirements must be an array"),
  validate,
], ctrl.create);

router.put(   "/:id", protect, editorHrOrAdmin, ctrl.update);
router.delete("/:id", protect, hrOrAdmin,       ctrl.remove);

module.exports = router;
