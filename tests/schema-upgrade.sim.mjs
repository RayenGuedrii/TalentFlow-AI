process.env.DB_PASSWORD='x'; process.env.SESSION_SECRET='y';

globalThis.__schema = { tables: new Map([
  ['documents', new Set(['id','tipo_documento','file_path','ocr_text','ocr_pages','campi_canonici_json','data_creazione','word_path','content_hash'])],
  ['document_fields', new Set(['id','document_id','campo','valore'])],
  ['document_jobs', new Set(['id','file_name','file_path','upload_date','status','document_id','error_message','phase','progress','cancelled','started_at','completed_at','updated_at','phase_key'])],
  ['person_profiles', new Set(['id','full_name','email','role','profile_type','profile_json','source_documents_json','needs_matching'])],
  ['app_users', new Set(['id','username','password_hash'])],
]), indexes:new Set(), log:[] };
const { initDb } = await import('/home/claude/backend/src/db_setup.js');
await initDb();
const S = globalThis.__schema;
console.log('\n=== repairs ===');
S.log.forEach(l=>console.log('  '+l));
console.log('\napp_users now:', [...S.tables.get('app_users')].join(', '));
const need=['username','password_hash','full_name','is_active','created_at','last_login_at'];
const missing=need.filter(c=>!S.tables.get('app_users').has(c));
console.log(missing.length? 'STILL MISSING: '+missing : '\nALL REQUIRED COLUMNS PRESENT');
