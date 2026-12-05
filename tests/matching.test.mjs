process.env.DB_PASSWORD='x'; process.env.SESSION_SECRET='y';
const M = await import('../src/services/matching.js');
const P = await import('../src/services/profiles.js');

let pass=0, fail=0;
const eq=(l,a,b)=>{const ok=JSON.stringify(a)===JSON.stringify(b);
  ok?pass++:(fail++,console.log(`FAIL ${l}\n  got ${JSON.stringify(a)}\n  exp ${JSON.stringify(b)}`));};

eq('perfect=100', M.computeFinalMatchScore({semantic:1,skill:1,mustHave:1,seniority:1,seniorityNumeric:1,role:1,bonus:1}),100);
eq('zero=0', M.computeFinalMatchScore({semantic:0,skill:0,mustHave:0,seniority:0,seniorityNumeric:0,role:0,bonus:0}),0);

eq('semantic only', M.computeFinalMatchScore({semantic:1,skill:0,mustHave:0,seniority:0,seniorityNumeric:0,role:0,bonus:0}),25);

eq('anni', M.extractRequiredYearsFromJob('cerchiamo con 5 anni di esperienza'),5);
eq('years en', M.extractRequiredYearsFromJob('at least 3 years'),3);
eq('max wins', M.extractRequiredYearsFromJob('2 anni minimo, ideale 7 anni'),7);
eq('none', M.extractRequiredYearsFromJob('nessun requisito'),null);

eq('no requirement', M.computeSeniorityScore(null, 8),0.5);
eq('unknown profile', M.computeSeniorityScore(5, null),0);
eq('exact', M.computeSeniorityScore(5,5),1.0);
eq('close', M.computeSeniorityScore(5,7),0.75);
eq('far', M.computeSeniorityScore(5,10),0.45);
eq('very far', M.computeSeniorityScore(5,20),0.25);

eq('bonus full', M.computeBonusScore({certifications:['a'],language_details:[{}],education_details:[{}]}),1);
eq('bonus none', M.computeBonusScore({}),0);

const pj={role:'Developer',experience_details:[{role:'Dev',company:'ACME',description:'API',start_date:'2019'}],
  certifications:['AWS'],language_details:[{language:'Italiano',level:'Madrelingua'}],education_details:[{degree:'Laurea',institution:'PoliMi'}]};
const t=[M.buildRoleText(pj,'Lead'),M.buildExperienceText(pj),M.buildBonusText(pj),M.buildProfileMatchingText(pj,['sql'])].join('|');
eq('no undefined in texts', /undefined|null/.test(t), false);
eq('role text', M.buildRoleText(pj,'Lead'),'Lead. Developer. Dev');

eq('years span', P.getProfileYears({experience_details:[{start_date:'2015'},{end_date:'2023'}]}),8);
eq('years declared', P.getProfileYears({years_experience:'6,5'}),6.5);
eq('years unknown', P.getProfileYears({}),null);

eq('real name', P.isValidPersonName('Mario Rossi'),true);
eq('srl rejected', P.isValidPersonName('ACME Srl'),false);
eq('single word', P.isValidPersonName('Mario'),false);
eq('title stripped', P.isValidPersonName('Arch. Giulia Bianchi'),true);
eq('studio rejected', P.isValidPersonName('Studio Legale Bianchi'),false);

eq('empty profile', P.computeCompleteness({},false),0);
const full={full_name:'x',email:'e',phone:'p',role:'r',skills:['a'],experience_details:[{}],education_details:[{}],language_details:[{}]};
eq('full profile', P.computeCompleteness(full,true),100);
eq('halved without cv', P.computeCompleteness(full,false),50);

eq('bad json', P.safeJsonList('{not json'),[]);
eq('object not list', P.safeJsonList('{"a":1}'),[]);
eq('good list', P.safeJsonList('["a","b"]'),['a','b']);
eq('null', P.safeJsonList(null),[]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
