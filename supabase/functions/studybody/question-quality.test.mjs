import assert from 'node:assert/strict';
import {test} from 'node:test';
import {balanceMcqs,validMcq,questionDifficulty,difficultyLabel,leaksAnswer,sameQuestion,fixedOrderMcq} from './question-quality.ts';
const question=()=>({prompt:'Which change increases cardiac output?',options:[{id:'A',text:'A faster heart rate'},{id:'B',text:'A slower heart rate'},{id:'C',text:'A lower stroke volume'},{id:'D',text:'A smaller stroke volume'}],correct_answer:'A',explanation:'Option A increases output; choice B and (C) reduce it.',source_refs:[{file:'Physiology.pdf',page:'Page 5'}]});
function seeded(seed){let s=seed;return()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296;};}
test('only Recall and Applied survive legacy values and adaptive hints',()=>{
 assert.equal(questionDifficulty('easy'),'medium');assert.equal(questionDifficulty('recall','harder'),'medium');assert.equal(questionDifficulty('applied'),'hard');assert.equal(questionDifficulty(undefined,'easier'),'medium');assert.equal(questionDifficulty(undefined,'harder'),'hard');assert.equal(difficultyLabel('medium'),'Recall');assert.equal(difficultyLabel('hard'),'Applied');
});
test('rejects long-answer giveaways, duplicates, missing options and invalid keys',()=>{
 assert.equal(validMcq(question()),true);
 const long=question();long.options[0].text='The heart beats at an increased rate in order to raise the delivery of oxygenated blood to the working skeletal muscles.';assert.equal(validMcq(long),false);
 const duplicate=question();duplicate.options[1].text=duplicate.options[0].text;assert.equal(validMcq(duplicate),false);
 const missing=question();missing.options.pop();assert.equal(validMcq(missing),false);
 const wrong=question();wrong.correct_answer='E';assert.equal(validMcq(wrong),false);
 const all=question();all.options[3].text='All of the above';assert.equal(validMcq(all),true);assert.equal(fixedOrderMcq(all),true);
});
test('all full and partial set sizes are balanced without changing what is correct',()=>{
 for(let size=1;size<=80;size++)for(let seed=1;seed<=5;seed++){
  const originals=Array.from({length:size},()=>question()),output=balanceMcqs(originals,seeded(seed));
  const counts=Object.fromEntries(['A','B','C','D'].map(id=>[id,output.filter(q=>q.correct_answer===id).length]));
  assert.ok(Math.max(...Object.values(counts))-Math.min(...Object.values(counts))<=1);
  for(const q of output){
   assert.deepEqual(q.options.map(o=>o.id),['A','B','C','D']);
   assert.equal(q.options.find(o=>o.id===q.correct_answer).text,'A faster heart rate');
   assert.ok(q.explanation.startsWith(`Option ${q.correct_answer} increases`));
   const slow=q.options.find(o=>o.text==='A slower heart rate').id;
   const lower=q.options.find(o=>o.text==='A lower stroke volume').id;
   assert.ok(q.explanation.includes(`choice ${slow}`));assert.ok(q.explanation.includes(`(${lower})`));
  }
  assert.equal(originals[0].correct_answer,'A');
 }
});
test('shuffle varies with seed and does not force each group of four to be one of each',()=>{
 const qs=Array.from({length:20},()=>question());
 const a=balanceMcqs(qs,seeded(1)).map(q=>q.correct_answer),b=balanceMcqs(qs,seeded(5)).map(q=>q.correct_answer);
 assert.notDeepEqual(a,b);assert.ok(Array.from({length:5},(_,i)=>new Set(a.slice(i*4,i*4+4)).size).some(n=>n<4));
 assert.throws(()=>balanceMcqs([{...question(),correct_answer:'X'}]),/invalid/);
});
test('rejects stems that hand over the answer words',()=>{
 assert.equal(leaksAnswer(question()),false);
 const leak={...question(),prompt:'Which statement about faster heart rate and cardiac output is correct?',options:[{id:'A',text:'Faster heart rate raises output'},{id:'B',text:'Slower pulse lowers stroke volume'},{id:'C',text:'Lower preload reduces stroke volume'},{id:'D',text:'Smaller venous return lowers volume'}]};
 assert.equal(leaksAnswer(leak),true);
});
test('catches the same fact asked twice in different words',()=>{
 const mk=(prompt,answer)=>({prompt,options:[{id:'A',text:answer},{id:'B',text:'x'},{id:'C',text:'y'},{id:'D',text:'z'}],correct_answer:'A'});
 const a=mk('Which institution was established in 1948 as a branch of the University of London to provide medical education in Nigeria?','University College Hospital, Ibadan');
 const b=mk('Which institution established in 1948 in Ibadan served as a branch of the University of London for medical education?','University College Hospital, Ibadan');
 assert.equal(sameQuestion(a,b),true);
 assert.equal(sameQuestion(a,{prompt:b.prompt}),true);
 const c=mk('Which drug is first-line for uncomplicated malaria in pregnancy during the first trimester?','Quinine plus clindamycin');
 const d=mk('Which drug is contraindicated for severe malaria complicated by renal failure in adults?','Primaquine');
 assert.equal(sameQuestion(c,d),false);
});
test('five-option questions balance over A-E and fixed exam formats keep their letters',()=>{
 const five=()=>({prompt:'The nerve supply of the lumbricals matches that of:',options:[{id:'A',text:'Flexor digitorum profundus'},{id:'B',text:'Flexor digitorum superficialis'},{id:'C',text:'Extensor digitorum'},{id:'D',text:'Palmar interossei'},{id:'E',text:'Flexor pollicis longus'}],correct_answer:'A',explanation:'Both are split between median and ulnar nerves.'});
 assert.equal(validMcq(five()),true);
 const out=balanceMcqs(Array.from({length:50},five),seeded(3));
 const counts=['A','B','C','D','E'].map(id=>out.filter(q=>q.correct_answer===id).length);
 assert.ok(Math.max(...counts)-Math.min(...counts)<=1);
 for(const q of out)assert.equal(q.options.find(o=>o.id===q.correct_answer).text,'Flexor digitorum profundus');
 const ar={prompt:'Assertion: Muscle glycogenolysis ends in lactate.\nReason: Muscle lacks glucose-6-phosphatase.',options:[{id:'A',text:'Both are true and the reason explains the assertion'},{id:'B',text:'Both are true but the reason does not explain the assertion'},{id:'C',text:'The assertion is true but the reason is false'},{id:'D',text:'The assertion is false but the reason is true'},{id:'E',text:'Both the assertion and the reason are false'}],correct_answer:'B',explanation:'x'};
 const k={prompt:'Concerning type 2 diabetes:\n1. a\n2. b\n3. c\n4. d',options:[{id:'A',text:'1, 2 and 3 are correct'},{id:'B',text:'1 and 3 are correct'},{id:'C',text:'2 and 4 are correct'},{id:'D',text:'Only 4 is correct'},{id:'E',text:'All four are correct'}],correct_answer:'C',explanation:'x'};
 for(const q of [ar,k]){assert.equal(validMcq(q),true);assert.equal(fixedOrderMcq(q),true);assert.equal(leaksAnswer(q),false);}
 const [a2,k2]=balanceMcqs([ar,k],seeded(9));assert.deepEqual(a2,ar);assert.deepEqual(k2,k);
 assert.equal(fixedOrderMcq(five()),false);
});
