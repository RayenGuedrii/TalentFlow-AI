

import bcrypt from 'bcryptjs';
import { query, first } from './db.js';
import { config } from './config.js';

const TABLES = [
  {
    name: 'app_users',
    ddl: `
      CREATE TABLE app_users (
        id            INT IDENTITY(1,1) PRIMARY KEY,
        username      NVARCHAR(150) NOT NULL UNIQUE,
        password_hash NVARCHAR(255) NOT NULL,
        full_name     NVARCHAR(255) NULL,
        is_active     BIT NOT NULL DEFAULT 1,
        created_at    DATETIME NOT NULL DEFAULT GETDATE(),
        last_login_at DATETIME NULL
      )`,
  },
  {
    name: 'documents',
    ddl: `
      CREATE TABLE documents (
        id                  INT IDENTITY(1,1) PRIMARY KEY,
        tipo_documento      NVARCHAR(100) NULL,
        file_path           NVARCHAR(500) NULL,
        ocr_text            NVARCHAR(MAX) NULL,
        ocr_pages           NVARCHAR(MAX) NULL,
        campi_canonici_json NVARCHAR(MAX) NULL,
        word_path           NVARCHAR(500) NULL,
        content_hash        NVARCHAR(64) NULL,
        data_creazione      DATETIME NULL DEFAULT GETDATE()
      )`,
    indexes: [
      'CREATE INDEX ix_documents_tipo ON documents (tipo_documento)',
      'CREATE INDEX ix_documents_hash ON documents (content_hash)',
    ],
  },
  {
    name: 'document_fields',
    ddl: `
      CREATE TABLE document_fields (
        id          INT IDENTITY(1,1) PRIMARY KEY,
        document_id INT NULL REFERENCES documents(id),
        campo       NVARCHAR(200) NULL,
        valore      NVARCHAR(MAX) NULL
      )`,
    indexes: ['CREATE INDEX ix_document_fields_doc ON document_fields (document_id)'],
  },
  {
    name: 'document_jobs',
    ddl: `
      CREATE TABLE document_jobs (
        id            INT IDENTITY(1,1) PRIMARY KEY,
        file_name     NVARCHAR(255) NULL,
        file_path     NVARCHAR(500) NULL,
        upload_date   DATETIME NULL DEFAULT GETDATE(),
        status        NVARCHAR(50) NULL DEFAULT 'queued',
        document_id   INT NULL REFERENCES documents(id),
        error_message NVARCHAR(MAX) NULL,
        phase         NVARCHAR(100) NULL,
        phase_key     NVARCHAR(50) NULL,
        progress      INT NULL DEFAULT 0,
        cancelled     INT NULL DEFAULT 0,
        started_at    DATETIME NULL,
        completed_at  DATETIME NULL,
        updated_at    DATETIME NULL
      )`,
    indexes: ['CREATE INDEX ix_document_jobs_status ON document_jobs (status)'],
  },
  {
    name: 'person_profiles',
    ddl: `
      CREATE TABLE person_profiles (
        id                    INT IDENTITY(1,1) PRIMARY KEY,
        full_name             NVARCHAR(500) NULL,
        email                 NVARCHAR(500) NULL,
        phone                 NVARCHAR(100) NULL,
        address               NVARCHAR(500) NULL,
        role                  NVARCHAR(500) NULL,
        profile_type          NVARCHAR(50) NULL,
        employee_id           NVARCHAR(100) NULL,
        candidate_id          NVARCHAR(100) NULL,
        profile_match_status  NVARCHAR(50) NULL,
        profile_match_reason  NVARCHAR(MAX) NULL,
        suggested_role        NVARCHAR(255) NULL,
        profile_json          NVARCHAR(MAX) NULL,
        source_documents_json NVARCHAR(MAX) NULL,
        last_updated          DATETIME NULL,
        created_at            DATETIME NULL,
        needs_matching        BIT NOT NULL DEFAULT 0,
        profile_origin        NVARCHAR(50) NULL,
        ai_summary_text       NVARCHAR(MAX) NULL,
        ai_summary_hash       NVARCHAR(64) NULL,
        ai_summary_updated_at DATETIME NULL
      )`,
  },
  {
    name: 'person_profile_skills',
    ddl: `
      CREATE TABLE person_profile_skills (
        id         INT IDENTITY(1,1) PRIMARY KEY,
        profile_id INT NOT NULL REFERENCES person_profiles(id),
        skill      NVARCHAR(500) NOT NULL
      )`,
    indexes: ['CREATE INDEX ix_pps_profile ON person_profile_skills (profile_id)'],
  },
  {
    name: 'person_profile_experiences',
    ddl: `
      CREATE TABLE person_profile_experiences (
        id          INT IDENTITY(1,1) PRIMARY KEY,
        profile_id  INT NOT NULL REFERENCES person_profiles(id),
        role        NVARCHAR(500) NULL,
        company     NVARCHAR(500) NULL,
        start_date  NVARCHAR(100) NULL,
        end_date    NVARCHAR(100) NULL,
        description NVARCHAR(MAX) NULL,
        sort_order  INT NULL
      )`,
    indexes: ['CREATE INDEX ix_ppe_profile ON person_profile_experiences (profile_id)'],
  },
  {
    name: 'person_profile_education',
    ddl: `
      CREATE TABLE person_profile_education (
        id          INT IDENTITY(1,1) PRIMARY KEY,
        profile_id  INT NOT NULL REFERENCES person_profiles(id),
        degree      NVARCHAR(500) NULL,
        institution NVARCHAR(500) NULL,
        start_date  NVARCHAR(100) NULL,
        end_date    NVARCHAR(100) NULL,
        sort_order  INT NULL
      )`,
    indexes: ['CREATE INDEX ix_ppedu_profile ON person_profile_education (profile_id)'],
  },
  {
    name: 'person_profile_languages',
    ddl: `
      CREATE TABLE person_profile_languages (
        id         INT IDENTITY(1,1) PRIMARY KEY,
        profile_id INT NOT NULL REFERENCES person_profiles(id),
        language   NVARCHAR(200) NULL,
        level      NVARCHAR(200) NULL
      )`,
    indexes: ['CREATE INDEX ix_pplang_profile ON person_profile_languages (profile_id)'],
  },
  {
    name: 'hr_employee_snapshot',
    ddl: `
      CREATE TABLE hr_employee_snapshot (
        id                INT IDENTITY(1,1) PRIMARY KEY,
        employee_id       NVARCHAR(100) NULL,
        full_name         NVARCHAR(500) NULL,
        email_aziendale   NVARCHAR(500) NULL,
        current_role      NVARCHAR(255) NULL,
        job_title         NVARCHAR(255) NULL,
        contract_level    NVARCHAR(100) NULL,
        seniority         NVARCHAR(100) NULL,
        business_unit     NVARCHAR(255) NULL,
        cost_center       NVARCHAR(255) NULL,
        manager           NVARCHAR(500) NULL,
        ral               DECIMAL(18,2) NULL,
        hire_date         NVARCHAR(100) NULL,
        status            NVARCHAR(100) NULL,
        source_updated_at DATETIME NULL,
        imported_at       DATETIME NULL
      )`,
  },
  {
    name: 'candidate_snapshot',
    ddl: `
      CREATE TABLE candidate_snapshot (
        id                INT IDENTITY(1,1) PRIMARY KEY,
        candidate_id      NVARCHAR(50) NULL,
        full_name         NVARCHAR(255) NULL,
        email             NVARCHAR(255) NULL,
        phone             NVARCHAR(50) NULL,
        address           NVARCHAR(500) NULL,
        current_role      NVARCHAR(255) NULL,
        source_system     NVARCHAR(100) NULL,
        status            NVARCHAR(50) NULL,
        source_updated_at DATETIME NULL,
        imported_at       DATETIME NULL
      )`,
  },
  {
    name: 'job_descriptions',
    ddl: `
      CREATE TABLE job_descriptions (
        id                       INT IDENTITY(1,1) PRIMARY KEY,
        title                    NVARCHAR(500) NULL,
        description              NVARCHAR(MAX) NOT NULL,
        status                   NVARCHAR(50) NOT NULL DEFAULT 'pending',
        error_message            NVARCHAR(MAX) NULL,
        job_skills_json          NVARCHAR(MAX) NULL,
        must_have_skills_json    NVARCHAR(MAX) NULL,
        nice_to_have_skills_json NVARCHAR(MAX) NULL,
        role_title               NVARCHAR(500) NULL,
        years_experience         DECIMAL(9,2) NULL,
        published_at             DATETIME NULL DEFAULT GETDATE(),
        processed_at             DATETIME NULL
      )`,
    indexes: ['CREATE INDEX ix_job_descriptions_status ON job_descriptions (status)'],
  },
  {
    name: 'job_profile_matches',
    ddl: `
      CREATE TABLE job_profile_matches (
        id                  INT IDENTITY(1,1) PRIMARY KEY,
        job_id              INT NOT NULL,
        profile_id          INT NOT NULL,
        full_name           NVARCHAR(500) NULL,
        profile_type        NVARCHAR(50) NULL,
        profile_origin      NVARCHAR(50) NULL,
        score               INT NULL,
        recommendation      NVARCHAR(100) NULL,
        recommendation_key  NVARCHAR(50) NULL,
        matching_skills     NVARCHAR(MAX) NULL,
        missing_skills      NVARCHAR(MAX) NULL,
        skill_match_details NVARCHAR(MAX) NULL,
        breakdown_json      NVARCHAR(MAX) NULL,
        summary             NVARCHAR(MAX) NULL,
        summary_key_json    NVARCHAR(MAX) NULL,
        reason              NVARCHAR(MAX) NULL,
        computed_at         DATETIME NULL DEFAULT GETDATE()
      )`,
    indexes: [
      'CREATE INDEX ix_jpm_job ON job_profile_matches (job_id)',
      'CREATE INDEX ix_jpm_profile ON job_profile_matches (profile_id)',
    ],
  },
];

function deriveColumnMigrations() {
  const migrations = [];

  for (const table of TABLES) {
    const body = table.ddl.match(/CREATE TABLE \w+ \(([\s\S]*)\)\s*$/)?.[1];
    if (!body) continue;

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim().replace(/,$/, '');
      if (!line) continue;

      const match = line.match(/^(\w+)\s+(.+)$/);
      if (!match) continue;

      const [, name, rawDefinition] = match;

      if (/IDENTITY|PRIMARY KEY/i.test(rawDefinition)) continue;

      let definition = rawDefinition
        .replace(/\bNOT NULL\b/gi, '')
        .replace(/\bUNIQUE\b/gi, '')
        .replace(/\bREFERENCES\s+\w+\s*\([^)]*\)/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

      let defaultClause = '';
      const defaultMatch = definition.match(/\bDEFAULT\s+(\w+\([^)]*\)|\S+)/i);
      if (defaultMatch) {
        defaultClause = ` DEFAULT ${defaultMatch[1]}`;
        definition = definition.replace(defaultMatch[0], '').replace(/\s+/g, ' ').trim();
      }
      if (!/\bNULL\b/i.test(definition)) definition += ' NULL';

      migrations.push([table.name, name, `${definition}${defaultClause}`]);
    }
  }
  return migrations;
}

const ADDED_COLUMNS = deriveColumnMigrations();

export async function initDb() {
  for (const table of TABLES) {
    await query(`
      IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = '${table.name}')
      BEGIN ${table.ddl} END
    `);
  }

  for (const [table, column, definition] of ADDED_COLUMNS) {
    await query(`
      IF EXISTS (SELECT 1 FROM sys.tables WHERE name = '${table}')
         AND NOT EXISTS (
           SELECT 1 FROM sys.columns
           WHERE object_id = OBJECT_ID('${table}') AND name = '${column}')
      BEGIN ALTER TABLE ${table} ADD ${column} ${definition} END
    `);
  }

  for (const table of TABLES) {
    for (const idx of table.indexes || []) {
      const idxName = idx.match(/CREATE INDEX (\w+)/)[1];

      const columns = idx.match(/\(([^)]*)\)\s*$/)[1].split(',').map((c) => c.trim());
      const columnGuard = columns
        .map((c) => `EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('${table.name}') AND name = '${c}')`)
        .join(' AND ');

      await query(`
        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = '${idxName}')
           AND EXISTS (SELECT 1 FROM sys.tables WHERE name = '${table.name}')
           AND ${columnGuard}
        BEGIN ${idx} END
      `);
    }
  }

  console.log('[db] schema verified');
  await seedInitialAdmin();
  await recoverStuckJobs();
}

async function seedInitialAdmin() {
  const count = await first('SELECT COUNT(*) AS n FROM app_users');
  if (count && count.n > 0) return;

  const { initialUser, initialPassword } = config.auth;
  if (!initialUser || !initialPassword) {
    console.warn('[db] app_users is empty and INITIAL_ADMIN_USER / INITIAL_ADMIN_PASSWORD are not set — nobody can log in yet.');
    return;
  }
  if (initialPassword.length < 10) {
    console.warn('[db] INITIAL_ADMIN_PASSWORD is shorter than 10 characters — refusing to create the account.');
    return;
  }

  const hash = await bcrypt.hash(initialPassword, 12);
  await query(
    `INSERT INTO app_users (username, password_hash, full_name) VALUES (@u, @h, @f)`,
    { u: initialUser, h: hash, f: initialUser }
  );
  console.log(`[db] initial account "${initialUser}" created — remove INITIAL_ADMIN_* from .env now.`);
}

async function recoverStuckJobs() {
  const result = await query(`
    UPDATE document_jobs
    SET status = 'queued', phase = NULL, phase_key = NULL, progress = 0, updated_at = GETDATE()
    WHERE status = 'processing'
  `);
  const n = result.rowsAffected?.[0] || 0;
  if (n) console.log(`[db] ${n} interrupted job(s) put back in the queue`);
}
