const path = require("path");
const fs   = require("fs");
const { query } = require("../config/db");
const { success, created, notFound, badRequest, paginated } = require("../utils/response");
const { paginate, buildPagination } = require("../utils/pagination");

// GET /api/careers
const getAll = async (req, res, next) => {
  try {
    const { is_active, employment_type, department, page = 1, limit = 10 } = req.query;
    const { offset, limit: lim, page: p } = paginate(page, limit);

    const conditions = [];
    const params = [];
    let i = 1;

    if (is_active !== undefined) { conditions.push(`is_active = $${i++}`); params.push(is_active === "true"); }
    if (employment_type)         { conditions.push(`employment_type = $${i++}`); params.push(employment_type); }
    if (department)              { conditions.push(`department ILIKE $${i++}`); params.push(`%${department}%`); }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const count = await query(`SELECT COUNT(*) FROM careers ${where}`, params);

    params.push(lim, offset);
    const result = await query(
      `SELECT * FROM careers ${where} ORDER BY posted_at DESC LIMIT $${i++} OFFSET $${i}`,
      params
    );
    return paginated(res, result.rows, buildPagination(count.rows[0].count, p, lim));
  } catch (err) { next(err); }
};

// GET /api/careers/:id
const getOne = async (req, res, next) => {
  try {
    const result = await query("SELECT * FROM careers WHERE id = $1", [req.params.id]);
    if (!result.rows.length) return notFound(res, "Job not found");
    return success(res, result.rows[0]);
  } catch (err) { next(err); }
};

// GET /api/careers/applications — admin list of applicants
const getApplications = async (req, res, next) => {
  try {
    const { career_id, has_read, page = 1, limit = 10 } = req.query;
    const { offset, limit: lim, page: p } = paginate(page, limit);

    const conditions = [];
    const params = [];
    let i = 1;

    if (career_id) { conditions.push(`ja.career_id = $${i++}`); params.push(career_id); }
    if (has_read !== undefined) { conditions.push(`ja.has_read = $${i++}`); params.push(has_read === "true"); }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const count = await query(`SELECT COUNT(*) FROM job_applications ja ${where}`, params);

    params.push(lim, offset);
    const result = await query(
      `SELECT ja.*,
              c.title          AS job_title,
              c.department     AS job_department,
              c.employment_type AS job_employment_type,
              c.location       AS job_location
         FROM job_applications ja
         LEFT JOIN careers c ON c.id = ja.career_id
         ${where}
         ORDER BY ja.created_at DESC
         LIMIT $${i++} OFFSET $${i}`,
      params
    );
    return paginated(res, result.rows, buildPagination(count.rows[0].count, p, lim));
  } catch (err) { next(err); }
};

// GET /api/careers/applications/:id — single application
const getApplication = async (req, res, next) => {
  try {
    const result = await query(
      `SELECT ja.*,
              c.title          AS job_title,
              c.department     AS job_department,
              c.employment_type AS job_employment_type,
              c.location       AS job_location
         FROM job_applications ja
         LEFT JOIN careers c ON c.id = ja.career_id
         WHERE ja.id = $1`,
      [req.params.id]
    );
    if (!result.rows.length) return notFound(res, "Application not found");
    return success(res, result.rows[0]);
  } catch (err) { next(err); }
};

// PATCH /api/careers/applications/:id/read — mark application as (un)read
const markApplicationRead = async (req, res, next) => {
  try {
    const hasRead = req.body && typeof req.body.has_read === "boolean" ? req.body.has_read : true;
    const result = await query(
      `UPDATE job_applications
          SET has_read = $1
        WHERE id = $2
        RETURNING id, has_read`,
      [hasRead, req.params.id]
    );
    if (!result.rows.length) return notFound(res, "Application not found");
    return success(res, result.rows[0], hasRead ? "Application marked as read" : "Application marked as unread");
  } catch (err) { next(err); }
};

// Delete an uploaded file from disk (best-effort, never throws on missing files)
const deleteApplicationFile = (fileUrl) => {
  if (!fileUrl) return;
  try {
    const filename = path.basename(fileUrl);
    const fullPath = path.join(__dirname, "..", "..", "uploads", filename);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch (_) { /* silent */ }
};

// POST /api/careers
const create = async (req, res, next) => {
  try {
    const {
      title, department, location, employment_type,
      description, requirements, benefits,
      key_deliverables, skills_competencies, personal_attributes,
      application_procedures,
      salary_range, deadline, max_age,
    } = req.body;

    const result = await query(
      `INSERT INTO careers (
        title, department, location, employment_type,
        description, requirements, benefits,
        key_deliverables, skills_competencies, personal_attributes,
        application_procedures,
        salary_range, deadline, max_age, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        title,
        department,
        location || "Kigali",
        employment_type || "full-time",
        description,
        JSON.stringify(requirements || []),
        JSON.stringify(benefits || []),
        JSON.stringify(key_deliverables || []),
        JSON.stringify(skills_competencies || []),
        JSON.stringify(personal_attributes || []),
        application_procedures || null,
        salary_range || null,
        deadline || null,
        max_age || null,
        req.user.id,
      ]
    );
    return created(res, result.rows[0], "Job posting created");
  } catch (err) { next(err); }
};

// PUT /api/careers/:id
const update = async (req, res, next) => {
  try {
    const {
      title, department, location, employment_type,
      description, requirements, benefits,
      key_deliverables, skills_competencies, personal_attributes,
      application_procedures,
      salary_range, deadline, max_age, is_active,
    } = req.body;

    const result = await query(
      `UPDATE careers SET
        title                  = COALESCE($1,  title),
        department             = COALESCE($2,  department),
        location               = COALESCE($3,  location),
        employment_type        = COALESCE($4,  employment_type),
        description            = COALESCE($5,  description),
        requirements           = COALESCE($6,  requirements),
        benefits               = COALESCE($7,  benefits),
        key_deliverables       = COALESCE($8,  key_deliverables),
        skills_competencies    = COALESCE($9,  skills_competencies),
        personal_attributes    = COALESCE($10, personal_attributes),
        application_procedures = COALESCE($11, application_procedures),
        salary_range           = COALESCE($12, salary_range),
        deadline               = COALESCE($13, deadline),
        max_age                = COALESCE($14, max_age),
        is_active              = COALESCE($15, is_active),
        updated_at             = NOW()
       WHERE id = $16
       RETURNING *`,
      [
        title, department, location, employment_type, description,
        requirements        ? JSON.stringify(requirements)        : null,
        benefits            ? JSON.stringify(benefits)            : null,
        key_deliverables    ? JSON.stringify(key_deliverables)    : null,
        skills_competencies ? JSON.stringify(skills_competencies) : null,
        personal_attributes ? JSON.stringify(personal_attributes) : null,
        application_procedures ?? null,
        salary_range, deadline, max_age, is_active,
        req.params.id,
      ]
    );
    if (!result.rows.length) return notFound(res, "Job not found");
    return success(res, result.rows[0], "Job updated");
  } catch (err) { next(err); }
};

// POST /api/careers/apply
const apply = async (req, res, next) => {
  try {
    const {
      career_id, full_name, date_of_birth, phone, email,
      marital_status, gender,
      reference_1_name, reference_1_email, reference_1_phone,
      reference_2_name, reference_2_email, reference_2_phone,
      reference_3_name, reference_3_email, reference_3_phone,
    } = req.body;

    if (!full_name || !date_of_birth || !marital_status || !gender)
      return res.status(400).json({ success: false, message: "Missing required fields" });
    if (!phone && !email)
      return res.status(400).json({ success: false, message: "Phone or Email is required" });

    // All 3 references are required
    if (!reference_1_name || !reference_1_email || !reference_1_phone)
      return res.status(400).json({ success: false, message: "Reference 1 (name, email, and phone) is required" });
    if (!reference_2_name || !reference_2_email || !reference_2_phone)
      return res.status(400).json({ success: false, message: "Reference 2 (name, email, and phone) is required" });
    if (!reference_3_name || !reference_3_email || !reference_3_phone)
      return res.status(400).json({ success: false, message: "Reference 3 (name, email, and phone) is required" });

    const idFile          = req.files?.id_copy?.[0];
    const cvFile          = req.files?.cv?.[0];
    const academicFile    = req.files?.academic_paper?.[0];
    const coverLetterFile = req.files?.cover_letter?.[0];
    const otherFile       = req.files?.other_documents?.[0];

    if (!idFile || !cvFile || !academicFile)
      return res.status(400).json({ success: false, message: "ID, CV, and Academic paper are required" });

    const baseUrl = `/uploads/`;
    const result = await query(
      `INSERT INTO job_applications
        (career_id, full_name, date_of_birth, phone, email, marital_status, gender,
         id_file_url, cv_file_url, academic_file_url, cover_letter_url, other_docs_url,
         id_file_name, cv_file_name, academic_file_name, cover_letter_name, other_docs_name,
         reference_1_name, reference_1_email, reference_1_phone,
         reference_2_name, reference_2_email, reference_2_phone,
         reference_3_name, reference_3_email, reference_3_phone)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
       RETURNING id`,
      [
        career_id, full_name, date_of_birth, phone||null, email||null, marital_status, gender,
        baseUrl + idFile.filename,
        baseUrl + cvFile.filename,
        baseUrl + academicFile.filename,
        coverLetterFile ? baseUrl + coverLetterFile.filename : null,
        otherFile       ? baseUrl + otherFile.filename       : null,
        idFile.originalname,
        cvFile.originalname,
        academicFile.originalname,
        coverLetterFile ? coverLetterFile.originalname : null,
        otherFile       ? otherFile.originalname       : null,
        reference_1_name, reference_1_email, reference_1_phone,
        reference_2_name, reference_2_email, reference_2_phone,
        reference_3_name, reference_3_email, reference_3_phone,
      ]
    );
    return created(res, { id: result.rows[0].id }, "Application submitted successfully");
  } catch (err) { next(err); }
};

// DELETE /api/careers/applications/:id — admin only
const removeApplication = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      return badRequest(res, "Invalid application id");

    const result = await query(
      `DELETE FROM job_applications WHERE id = $1
       RETURNING id_file_url, cv_file_url, academic_file_url, cover_letter_url, other_docs_url`,
      [id]
    );
    if (!result.rows.length) return notFound(res, "Application not found");

    for (const url of Object.values(result.rows[0])) deleteApplicationFile(url);

    return success(res, { id }, "Application deleted");
  } catch (err) { next(err); }
};

// DELETE /api/careers/:id
const remove = async (req, res, next) => {
  try {
    const result = await query("DELETE FROM careers WHERE id = $1 RETURNING id", [req.params.id]);
    if (!result.rows.length) return notFound(res, "Job not found");
    return success(res, {}, "Job deleted");
  } catch (err) { next(err); }
};

module.exports = { getAll, getOne, getApplications, getApplication, markApplicationRead, create, update, remove, removeApplication, apply };
