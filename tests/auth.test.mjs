process.env.DB_PASSWORD='x'; process.env.SESSION_SECRET='y';
let pass=0,fail=0;
const t=async(l,fn,exp)=>{let got;try{got=await fn();}catch(e){got='THREW: '+e.message;}
  const ok=(typeof exp==='boolean')?(!!got===exp && !String(got).startsWith('THREW')):got===exp;
  ok?pass++:(fail++,console.log(`FAIL ${l}: ${JSON.stringify(got)}`));};

globalThis.__db={ noLastLogin:true, users:[
  {id:1,username:'admin',password_hash:'H::correct-horse-battery',full_name:'admin',is_active:true}]};
const {verifyCredentials}=await import('../src/auth.js');
await t('login works despite missing last_login_at', ()=>verifyCredentials('admin','correct-horse-battery'), true);
await t('wrong password still rejected', ()=>verifyCredentials('admin','nope'), false);

globalThis.__db={ noLastLogin:true, users:[{id:2,username:'old',password_hash:'H::correct-horse-battery'}]};
await t('login works on minimal app_users', ()=>verifyCredentials('old','correct-horse-battery'), true);

globalThis.__db={ noLastLogin:false, users:[
  {id:3,username:'ok',password_hash:'H::correct-horse-battery',is_active:true}]};
await t('normal case still fine', ()=>verifyCredentials('ok','correct-horse-battery'), true);

globalThis.__db={ noLastLogin:false, users:[
  {id:4,username:'dis',password_hash:'H::correct-horse-battery',is_active:false}]};
await t('disabled still rejected', ()=>verifyCredentials('dis','correct-horse-battery'), false);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
