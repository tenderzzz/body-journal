// Synthetic data shared by the packaged Mac and iPhone UI checks.
import { tsImport } from 'tsx/esm/api';
const { HealthStore } = await tsImport('../../electron/core/store.ts', import.meta.url);
const { FoodCatalog } = await tsImport('../../electron/core/nutrition.ts', import.meta.url);
const { addDays } = await tsImport('../../src/shared/energy.ts', import.meta.url);
const { detailOf } = await tsImport('../../src/shared/record-detail.ts', import.meta.url);

export const mealNames = ['青椒鸡饭','番茄蛋面','香煎豆腐便当','菌菇面','鲜虾云吞','三鲜水饺',
  '清蒸鲈鱼饭','咖喱鸡肉卷','绿豆粥','黑椒牛肉饭','红烧茄子煲仔饭','冬瓜排骨汤'];

export const foodNames = ['单独保存的牛奶', '复合维生素'];

export function seedMealProfile(vault) {
  const store = new HealthStore(vault, new FoodCatalog([]), vault + '/inbox', false);
  try {
    const today = store.energy.today();
    const range = n => ({low:n, high:n});
    const common = {version:1, timezone:'Asia/Shanghai', dateLocked:true};
    function meal(id, date, time, name, kcal, grams = 100) {
      const r = store.importEnvelope({...common, id, kind:'meal', text:name, occurredAt:date + 'T' + time + ':00+08:00'}).record;
      store.applyAnalysis(r.id, {summary:name, ingredients:[{name, foodId:null, grams:range(grams), assumption:'样例份量',
        nutrition:{source:'label',basis:'测试标签',per100g:{kcal:range(kcal),protein:range(14),carbs:range(26),fat:range(8)}}}]}, 'local',r.revision,true);
    }
    store.energy.saveProfile({effectiveDate:addDays(today,-31), age:30, heightCm:178, sex:'male',
      activity:'seated', strengthMinutes:range(60), strengthPerWeek:0, runMinutes:20, runPerWeek:0,
      runPace:360, generalAdult:true, usualSteps:5000});
    for (let i=0; i<28; i++) {
      const date = addDays(today, i-28);
      if (i%2===0) store.importEnvelope({...common,id:'test-weight-'+i,kind:'body',occurredAt:date+'T08:00:00+08:00',text:'体重',body:{weightKg:70}});
      meal('test-meal-'+i, date, '12:00', mealNames[i%mealNames.length], 200);
      meal('test-extra-'+i, date, '18:00', '当日其余摄入', 213, 1000);
    }
    meal('test-archived', addDays(today,-32), '12:00', '已停用的烤肉饭', 600);
    store.saveDish({name:'已停用的烤肉饭',recordIds:['test-archived'],active:false});
    store.saveMemory({kind:'food', text:'单独保存的牛奶', active:true, confirmed:true, startsAt:'2020-01-01T00:00:00Z',
      expiresAt:null, sourceIds:[], food:{name:'单独保存的牛奶',labelBasis:{quantity:100,unit:'ml'},perServing:{kcal:48,protein:3,carbs:5,fat:2}}});
    store.saveMemory({kind:'food', text:'复合维生素', active:true, confirmed:true, startsAt:'2020-01-01T00:00:00Z',
      expiresAt:null, sourceIds:[], food:{name:'复合维生素',aliases:['每日补剂'],labelBasis:{quantity:1,unit:'serving'},perServing:{kcal:0,protein:0,carbs:0,fat:0}}});
    store.saveMemory({kind:'food', text:mealNames[0], active:true, confirmed:true, startsAt:'2020-01-01T00:00:00Z',
      expiresAt:null, sourceIds:[], food:{name:mealNames[0],labelBasis:{quantity:100,unit:'g'},perServing:{kcal:200,protein:14,carbs:26,fat:8}}});
    if (!store.energy.calibrationCheck().eligible) throw Error('测试档案缺少校准建议');
    const library = {version:1, timezone:store.getSettings().timezone, goals:store.getSettings().goals,
      coach:store.coachProfile(), rules:store.exerciseRules(), aliases:[], dishes:store.commonDishes(),
      definitions:store.dishDefinitions(), memories:store.memories(), messages:[], revisions:[], energy:store.energy.export(), photos:[]};
    if (library.dishes.filter(d => d.active).length !== mealNames.length) throw Error('档案餐食清单不符');
    const rows = store.records().map(r => ({revision:1,replica:null,record:{
      id:r.id,kind:r.kind,text:r.text,occurredAt:r.occurredAt,timezone:r.timezone,body:r.body,
      deleted:false,photos:[],portions:[],detail:detailOf(r),
    }}));
    return {library,rows};
  } finally { store.close(); }
}
