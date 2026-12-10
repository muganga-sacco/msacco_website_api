const path = require("path");
const fs   = require("fs");
const { query } = require("../config/db");
const { success, created, notFound, badRequest, paginated } = require("../utils/response");
const { paginate, buildPagination } = require("../utils/pagination");

// ─── helpers ──────────────────────────────────────────────────────────────────

/** Attach locations and sections to an array of job postings */
const hydrate = async (rows) => {
  if (!rows.length) return rows;
  const ids = rows.map(r => r.id);

  const [locRes, secRes] = await Promise.all([
    query(
      `SELECT * FROM job_posting_locations WHERE job_posting_id = ANY($1) ORDER BY sort_order`,
      [ids]
    ),
    query(
      `SELECT * FROM job_posting_sections
       WHERE job_posting_id = ANY($1)
       ORDER BY COALESCE(group_sort, 0), sort_order`,
      [ids]
    ),
  ]);

  const locMap = {};
  locRes.rows.forEach(l => {
    if (!locMap[l.job_posting_id]) locMap[l.job_posting_id] = [];
    locMap[l.job_posting_id].push(l);
  });

  const secMap = {};
  const respGroups = {};
  secRes.rows.forEach(s => {
    if (s.section_type === "responsibilities") {
      if (!respGroups[s.job_posting_id]) respGroups[s.job_posting_id] = [];
      const list = respGroups[s.job_posting_id];
      const title = s.group_title || "";
      const sort = s.group_sort ?? 0;
      const last = list[list.length - 1];
      if (last && last.title === title && last.sort === sort) last.items.push(s.content);
      else list.push({ title, items: [s.content], sort });
      return;
    }
    if (!secMap[s.job_posting_id]) secMap[s.job_posting_id] = {};
    if (!secMap[s.job_posting_id][s.section_type]) secMap[s.job_posting_id][s.section_type] = [];
    secMap[s.job_posting_id][s.section_type].push(s.content);
  });

  return rows.map(r => {
    const groups = (respGroups[r.id] || []).map(({ title, items }) => ({ title, items }));
    return {
      ...r,
      locations:       locMap[r.id] || [],
      responsibility_groups: groups,
      responsibilities: groups.flatMap(g => g.items),
      goals:            secMap[r.id]?.goals            || [],
      skills:           secMap[r.id]?.skills           || [],
      requirements:     secMap[r.id]?.requirements     || [],
    };
  });
};

/** Turn admin input into titled responsibility groups. A blank title is a plain list. */
const asResponsibilityGroups = (responsibilityGroups, responsibilities) => {
  if (Array.isArray(responsibilityGroups)) {
    return responsibilityGroups
      .map((g, idx) => ({
        title: String(g?.title || "").trim(),
        items: (Array.isArray(g?.items) ? g.items : []).map(s => String(s).trim()).filter(Boolean),
        sort: idx,
      }))
      .filter(g => g.items.length);
  }
  const items = (responsibilities || []).map(s => String(s).trim()).filter(Boolean);
  return items.length ? [{ title: "", items, sort: 0 }] : [];
};

const rowsToResponsibilityGroups = (rows) => {
  const groups = [];
  rows.forEach(r => {
    const title = r.group_title || "";
    const sort = r.group_sort ?? 0;
    let group = groups.find(g => g.title === title && g.sort === sort);
    if (!group) {
      group = { title, items: [], sort };
      groups.push(group);
    }
    group.items.push(r.content);
  });
  return groups.sort((a, b) => a.sort - b.sort);
};

/** Upsert locations for a job posting inside an already-open client */
const saveLocations = async (client, jobId, locations) => {
  await client.query(`DELETE FROM job_posting_locations WHERE job_posting_id = $1`, [jobId]);
  if (!locations || !locations.length) return;
  for (let i = 0; i < locations.length; i++) {
    const { area_name, office_description } = locations[i];
    await client.query(
      `INSERT INTO job_posting_locations (job_posting_id, area_name, office_description, sort_order)
       VALUES ($1, $2, $3, $4)`,
      [jobId, area_name, office_description || null, i]
    );
  }
};

/** Upsert bullet sections for a job posting inside an already-open client */
const saveSections = async (client, jobId, sections) => {
  await client.query(`DELETE FROM job_posting_sections WHERE job_posting_id = $1`, [jobId]);

  const groups = asResponsibilityGroups(sections.responsibility_groups, sections.responsibilities);
  let order = 0;
  for (const group of groups) {
    for (const item of group.items) {
      await client.query(
        `INSERT INTO job_posting_sections
           (job_posting_id, section_type, content, sort_order, group_title, group_sort)
         VALUES ($1, 'responsibilities', $2, $3, $4, $5)`,
        [jobId, item, order++, group.title || null, group.sort]
      );
    }
  }

  const types = ["goals", "skills", "requirements"];
  for (const type of types) {
    const items = sections[type] || [];
    for (let i = 0; i < items.length; i++) {
      await client.query(
        `INSERT INTO job_posting_sections (job_posting_id, section_type, content, sort_order)
         VALUES ($1, $2, $3, $4)`,
        [jobId, type, items[i], i]
      );
    }
  }
};

// ─── job postings ─────────────────────────────────────────────────────────────

// GET /api/careers
const getAll = async (req, res, next) => {
  try {
    const { is_active, employment_period, page = 1, limit = 10 } = req.query;
    const { offset, limit: lim, page: p } = paginate(page, limit);

    const conditions = [];
    const params = [];
    let i = 1;

    if (is_active !== undefined) { conditions.push(`is_active = $${i++}`); params.push(is_active === "true"); }
    if (employment_period)       { conditions.push(`employment_period ILIKE $${i++}`); params.push(`%${employment_period}%`); }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const count = await query(`SELECT COUNT(*) FROM job_postings ${where}`, params);

    params.push(lim, offset);
    const result = await query(
      `SELECT * FROM job_postings ${where} ORDER BY created_at DESC LIMIT $${i++} OFFSET $${i}`,
      params
    );

    const hydrated = await hydrate(result.rows);
    return paginated(res, hydrated, buildPagination(count.rows[0].count, p, lim));
  } catch (err) { next(err); }
};

// GET /api/careers/:id
const getOne = async (req, res, next) => {
  try {
    const result = await query("SELECT * FROM job_postings WHERE id = $1", [req.params.id]);
    if (!result.rows.length) return notFound(res, "Job posting not found");
    const [hydrated] = await hydrate(result.rows);
    return success(res, hydrated);
  } catch (err) { next(err); }
};

// POST /api/careers
const create = async (req, res, next) => {
  const { pool } = require("../config/db");
  const client = await pool.connect();
  try {
    const {
      notice_number, notice_intro, notice, position_title, department, staff_count,
      employment_period, job_purpose, deadline, publication_date,
      status = "active",
      locations = [],
      responsibility_groups,
      responsibilities = [], goals = [], skills = [], requirements = [],
    } = req.body;

    await client.query("BEGIN");

    const publishedAt = status === "active" ? new Date() : null;

    const result = await client.query(
      `INSERT INTO job_postings (
         notice_number, notice_intro, notice, position_title, department, staff_count,
         employment_period, job_purpose, deadline, publication_date,
         status, published_at, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        notice_number, notice_intro, notice || null, position_title, department || null, staff_count || null,
        employment_period, job_purpose || null, deadline || null,
        publication_date || null, status, publishedAt, req.user.id,
      ]
    );

    const job = result.rows[0];
    await saveLocations(client, job.id, locations);
    await saveSections(client, job.id, { responsibility_groups, responsibilities, goals, skills, requirements });

    await client.query("COMMIT");

    const [hydrated] = await hydrate([job]);
    return created(res, hydrated, "Job posting created");
  } catch (err) {
    await client.query("ROLLBACK");
    next(err);
  } finally {
    client.release();
  }
};

// PUT /api/careers/:id
const update = async (req, res, next) => {
  const { pool } = require("../config/db");
  const client = await pool.connect();
  try {
    const {
      notice_number, notice_intro, notice, position_title, department, staff_count,
      employment_period, job_purpose, deadline, publication_date,
      status, is_active,
      locations,
      responsibility_groups,
      responsibilities, goals, skills, requirements,
    } = req.body;

    await client.query("BEGIN");

    const result = await client.query(
      `UPDATE job_postings SET
         notice_number     = COALESCE($1,  notice_number),
         notice_intro      = COALESCE($2,  notice_intro),
         notice            = COALESCE($3,  notice),
         position_title    = COALESCE($4,  position_title),
         department        = COALESCE($5,  department),
         staff_count       = COALESCE($6,  staff_count),
         employment_period = COALESCE($7,  employment_period),
         job_purpose       = COALESCE($8,  job_purpose),
         deadline          = COALESCE($9,  deadline),
         publication_date  = COALESCE($10, publication_date),
         status            = COALESCE($11, status),
         is_active         = COALESCE($12, is_active),
         updated_at        = NOW()
       WHERE id = $13
       RETURNING *`,
      [
        notice_number, notice_intro, notice, position_title, department,
        staff_count ?? null,
        employment_period, job_purpose,
        deadline ?? null, publication_date ?? null,
        status, is_active ?? null,
        req.params.id,
      ]
    );

    if (!result.rows.length) {
      await client.query("ROLLBACK");
      return notFound(res, "Job posting not found");
    }

    const job = result.rows[0];

    if (locations !== undefined)       await saveLocations(client, job.id, locations);
    if (responsibility_groups !== undefined ||
        responsibilities !== undefined ||
        goals !== undefined            ||
        skills !== undefined           ||
        requirements !== undefined) {
      const existing = await client.query(
        `SELECT section_type, content, sort_order, group_title, group_sort
         FROM job_posting_sections
         WHERE job_posting_id = $1
         ORDER BY COALESCE(group_sort, 0), sort_order`,
        [job.id]
      );
      const current = {};
      const currentResp = [];
      existing.rows.forEach(r => {
        if (r.section_type === "responsibilities") currentResp.push(r);
        else {
          if (!current[r.section_type]) current[r.section_type] = [];
          current[r.section_type].push(r.content);
        }
      });
      await saveSections(client, job.id, {
        responsibility_groups: responsibility_groups !== undefined
          ? responsibility_groups
          : (responsibilities !== undefined ? undefined : rowsToResponsibilityGroups(currentResp)),
        responsibilities: responsibility_groups !== undefined ? undefined : responsibilities,
        goals:            goals            ?? current.goals            ?? [],
        skills:           skills           ?? current.skills           ?? [],
        requirements:     requirements     ?? current.requirements     ?? [],
      });
    }

    await client.query("COMMIT");

    const [hydrated] = await hydrate([job]);
    return success(res, hydrated, "Job posting updated");
  } catch (err) {
    await client.query("ROLLBACK");
    next(err);
  } finally {
    client.release();
  }
};

// DELETE /api/careers/:id
const remove = async (req, res, next) => {
  try {
    // locations and sections cascade via FK
    const result = await query(
      "DELETE FROM job_postings WHERE id = $1 RETURNING id",
      [req.params.id]
    );
    if (!result.rows.length) return notFound(res, "Job posting not found");
    return success(res, {}, "Job posting deleted");
  } catch (err) { next(err); }
};

// ─── applications ──────────────────────────────────────────────────────────────

const deleteApplicationFile = (fileUrl) => {
  if (!fileUrl) return;
  try {
    const filename = path.basename(fileUrl);
    const fullPath = path.join(__dirname, "..", "..", "uploads", filename);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch (_) { /* silent */ }
};

// GET /api/careers/applications
const getApplications = async (req, res, next) => {
  try {
    const { job_posting_id, has_read, page = 1, limit = 10 } = req.query;
    const { offset, limit: lim, page: p } = paginate(page, limit);

    const conditions = [];
    const params = [];
    let i = 1;

    if (job_posting_id) { conditions.push(`ja.job_posting_id = $${i++}`); params.push(job_posting_id); }
    if (has_read !== undefined) { conditions.push(`ja.has_read = $${i++}`); params.push(has_read === "true"); }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const count = await query(`SELECT COUNT(*) FROM job_applications ja ${where}`, params);

    params.push(lim, offset);
    const result = await query(
      `SELECT ja.*,
              jp.position_title    AS job_title,
              jp.employment_period AS job_employment_period,
              jp.notice_number     AS job_notice_number
         FROM job_applications ja
         LEFT JOIN job_postings jp ON jp.id = ja.job_posting_id
         ${where}
         ORDER BY ja.created_at DESC
         LIMIT $${i++} OFFSET $${i}`,
      params
    );
    return paginated(res, result.rows, buildPagination(count.rows[0].count, p, lim));
  } catch (err) { next(err); }
};

// GET /api/careers/applications/:id
const getApplication = async (req, res, next) => {
  try {
    const result = await query(
      `SELECT ja.*,
              jp.position_title    AS job_title,
              jp.employment_period AS job_employment_period,
              jp.notice_number     AS job_notice_number
         FROM job_applications ja
         LEFT JOIN job_postings jp ON jp.id = ja.job_posting_id
         WHERE ja.id = $1`,
      [req.params.id]
    );
    if (!result.rows.length) return notFound(res, "Application not found");
    return success(res, result.rows[0]);
  } catch (err) { next(err); }
};

// PATCH /api/careers/applications/:id/read
const markApplicationRead = async (req, res, next) => {
  try {
    const hasRead = req.body && typeof req.body.has_read === "boolean" ? req.body.has_read : true;
    const result = await query(
      `UPDATE job_applications SET has_read = $1 WHERE id = $2 RETURNING id, has_read`,
      [hasRead, req.params.id]
    );
    if (!result.rows.length) return notFound(res, "Application not found");
    return success(res, result.rows[0], hasRead ? "Application marked as read" : "Application marked as unread");
  } catch (err) { next(err); }
};

// POST /api/careers/apply
const apply = async (req, res, next) => {
  try {
    const {
      job_posting_id, full_name, date_of_birth, phone, email,
      marital_status, gender,
      reference_1_name, reference_1_email, reference_1_phone,
      reference_2_name, reference_2_email, reference_2_phone,
      reference_3_name, reference_3_email, reference_3_phone,
    } = req.body;

    if (!full_name || !date_of_birth || !marital_status || !gender)
      return badRequest(res, "Missing required fields");
    if (!phone && !email)
      return badRequest(res, "Phone or Email is required");
    if (!reference_1_name || !reference_1_email || !reference_1_phone)
      return badRequest(res, "Reference 1 (name, email, and phone) is required");
    if (!reference_2_name || !reference_2_email || !reference_2_phone)
      return badRequest(res, "Reference 2 (name, email, and phone) is required");
    if (!reference_3_name || !reference_3_email || !reference_3_phone)
      return badRequest(res, "Reference 3 (name, email, and phone) is required");

    const idFile          = req.files?.id_copy?.[0];
    const cvFile          = req.files?.cv?.[0];
    const academicFile    = req.files?.academic_paper?.[0];
    const certFiles       = req.files?.professional_cert || [];
    const coverLetterFile = req.files?.cover_letter?.[0];
    const otherFile       = req.files?.other_documents?.[0];

    if (!idFile || !cvFile || !academicFile || !coverLetterFile)
      return badRequest(res, "ID, CV, academic paper, and cover letter are required");
    if (certFiles.some(f => path.extname(f.originalname).toLowerCase() !== ".pdf"))
      return badRequest(res, "Professional qualification certificates must be PDF files");
    const certs = certFiles.map(f => ({ url: `/uploads/${f.filename}`, name: f.originalname }));

    const baseUrl = `/uploads/`;
    const result = await query(
      `INSERT INTO job_applications
         (job_posting_id, full_name, date_of_birth, phone, email, marital_status, gender,
          id_file_url, cv_file_url, academic_file_url, professional_certs, cover_letter_url, other_docs_url,
          id_file_name, cv_file_name, academic_file_name, cover_letter_name, other_docs_name,
          reference_1_name, reference_1_email, reference_1_phone,
          reference_2_name, reference_2_email, reference_2_phone,
          reference_3_name, reference_3_email, reference_3_phone)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
       RETURNING id`,
      [
        job_posting_id, full_name, date_of_birth, phone || null, email || null, marital_status, gender,
        baseUrl + idFile.filename,
        baseUrl + cvFile.filename,
        baseUrl + academicFile.filename,
        JSON.stringify(certs),
        baseUrl + coverLetterFile.filename,
        otherFile       ? baseUrl + otherFile.filename       : null,
        idFile.originalname,
        cvFile.originalname,
        academicFile.originalname,
        coverLetterFile.originalname,
        otherFile       ? otherFile.originalname       : null,
        reference_1_name, reference_1_email, reference_1_phone,
        reference_2_name, reference_2_email, reference_2_phone,
        reference_3_name, reference_3_email, reference_3_phone,
      ]
    );
    return created(res, { id: result.rows[0].id }, "Application submitted successfully");
  } catch (err) { next(err); }
};

// DELETE /api/careers/applications/:id
const removeApplication = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      return badRequest(res, "Invalid application id");

    const result = await query(
      `DELETE FROM job_applications WHERE id = $1
       RETURNING id_file_url, cv_file_url, academic_file_url, professional_cert_url, professional_certs, cover_letter_url, other_docs_url`,
      [id]
    );
    if (!result.rows.length) return notFound(res, "Application not found");
    const removed = result.rows[0];
    const certs = Array.isArray(removed.professional_certs) ? removed.professional_certs : [];
    certs.forEach(cert => deleteApplicationFile(cert?.url));
    Object.entries(removed).forEach(([key, value]) => {
      if (key !== "professional_certs" && typeof value === "string") deleteApplicationFile(value);
    });
    return success(res, { id }, "Application deleted");
  } catch (err) { next(err); }
};

module.exports = {
  getAll, getOne, create, update, remove,
  getApplications, getApplication, markApplicationRead, apply, removeApplication,
};
