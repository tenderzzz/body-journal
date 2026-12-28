import type { FoodBasis, FoodCandidate, FoodPreset, FoodUnit, Ingredient, Macro, Range } from './types';
const round=(n:number)=>Math.round(n*100)/100;
const range=(n:number):Range=>({low:round(n),high:round(n)});
const macro=(values:FoodPreset['perServing'],scale=1):Macro=>({kcal:range(values.kcal*scale),protein:range(values.protein*scale),carbs:range(values.carbs*scale),fat:range(values.fat*scale)});
export const FOOD_UNIT_NAMES:Record<FoodUnit,string>={g:'g',ml:'ml',serving:'份'};
export function labelBasisOf(preset:FoodPreset):FoodBasis {
 if(preset.labelBasis)return preset.labelBasis;
 if(preset.servingGrams&&preset.servingGrams>0)return {quantity:preset.servingGrams,unit:'g'};
 throw new Error('食物标签缺少带单位的份量。');
}
export const foodServingLabel=(preset:FoodPreset)=>{const b=labelBasisOf(preset);return `${b.quantity}${FOOD_UNIT_NAMES[b.unit]}`;};
// Parentheses retain flavor and specification. Punctuation itself is not product identity.
export const normalizeFoodName=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\s，,、。·：:()（）\[\]【】]/g,'');
const DRINK_CORE=/拿铁|奶茶|美式|卡布奇诺|馥芮白|摩卡|冷萃|咖啡|乌龙茶|绿茶|红茶|茉莉花茶|柠檬茶|冰红茶|果茶|无糖茶|纯茶|茶饮|可乐|雪碧|芬达|七喜|汽水|碳酸饮料|苏打水|气泡水|矿泉水|纯净水|饮用水|柠檬水|电解质水|运动饮料|脉动|宝矿力|酸奶|豆浆|豆奶|脱脂牛奶|全脂牛奶|纯牛奶|牛乳|牛奶|燕麦奶|椰子水|椰汁|果汁|橙汁|苹果汁|蛋白饮|cola|soda|sparklingwater|coffee|latte|americano|cappuccino|espresso|soymilk|juice/iu;
export function isWaterBasedDrink(name:string,extra=''):boolean {
 const text=`${name} ${extra}`;
 if(/食用油|橄榄油|菜籽油|大豆油|花生油|香油|黄油|牛油|猪油|辣椒油|酱油|蚝油|沙拉酱|蛋黄酱|花生酱|芝麻酱|果酱|酱汁|调味液|调味汁|料汁|蜂蜜|糖浆|炼乳|淡奶油|稀奶油|奶油|芝士|\boil\b|\bsauce\b|\bsyrup\b|\bhoney\b|\bcream\b/iu.test(text))return false;
 return DRINK_CORE.test(text);
}
export function defaultDrinkServingMl(text:string):number {
 const explicit=text.match(/(\d+(?:\.\d+)?)\s*(?:ml|毫升)/i);
 if(explicit){
  const v=Number(explicit[1]);
  if(Number.isFinite(v)&&v>=20&&v<=2000)return v;
 }
 if(/可乐|雪碧|芬达|七喜|汽水|碳酸饮料|苏打水|气泡水|cola|soda|sparkling/iu.test(text))return 330;
 if(/拿铁|美式|卡布奇诺|馥芮白|摩卡|冷萃|咖啡|奶茶|乌龙茶|绿茶|红茶|茉莉花茶|柠檬茶|冰红茶|果茶|无糖茶|纯茶|茶饮|coffee|latte|americano|cappuccino|espresso/iu.test(text))return 360;
 return 250;
}
function drinkSugarTag(s:string):string|undefined {
 if(/无糖|零糖|0糖|不另外加糖|不加糖|zero|diet/iu.test(s))return 'zero';
 if(/微糖|三分糖|3分糖/u.test(s))return 'light';
 if(/少糖/u.test(s))return 'less';
 if(/半糖|五分糖|5分糖/u.test(s))return 'half';
 if(/七分糖|7分糖/u.test(s))return 'seven';
 if(/全糖|正常糖|标准糖/u.test(s))return 'full';
 return undefined;
}
function drinkMilkTag(s:string):string|undefined {
 if(/脱脂/u.test(s))return 'skim';
 if(/全脂/u.test(s))return 'whole';
 if(/燕麦/u.test(s))return 'oat';
 if(/生椰|椰乳/u.test(s))return 'coconut';
 if(/厚乳/u.test(s))return 'thick';
 if(/豆奶|豆乳/u.test(s))return 'soy';
 return undefined;
}
const compactDrinkText=(s:string)=>normalizeFoodName(s).replace(/牛奶/gu,'奶');
const DRINK_FLAVORS=['香草','榛果','焦糖','桂花','玫瑰','抹茶','可可','生酪','丝绒','海盐','开心果','伯爵','茉莉','蜜桃','葡萄','草莓','芒果','橙C','柚C'] as const;
const drinkFlavorSet=(s:string)=>{const t=s.normalize('NFKC');return new Set(DRINK_FLAVORS.filter(f=>t.includes(f)));};
const SPECIFIC_COFFEE=/拿铁|美式|卡布奇诺|馥芮白|摩卡|冷萃|latte|americano|cappuccino|espresso/iu;
const DRINK_MODIFIER_SPLIT=/(?:无糖|零糖|0糖|不另外加糖|不加糖|微糖|三分糖|3分糖|少糖|半糖|五分糖|5分糖|七分糖|7分糖|全糖|正常糖|标准糖|脱脂牛奶|全脂牛奶|脱脂奶|全脂奶|脱脂|全脂|纯牛奶|纯奶|牛乳|去冰|少冰|多冰|正常冰|常温|冰|热|温|超大杯|大杯|中杯|小杯|\d+(?:\.\d+)?\s*(?:ml|毫升|g|克))/giu;
function drinkIdentityTokens(preset:FoodPreset):string[] {
 const raw=[preset.brand,preset.name,preset.flavor].filter((x):x is string=>!!x&&!!x.trim());
 const fullText=raw.join(' ');
 const hasSpecificCoffee=SPECIFIC_COFFEE.test(fullText);
 const tokens:string[]=[];
 for(const part of raw){
  for(const seg of part.normalize('NFKC').toLowerCase().split(/[\s，,、。·：:()（）\[\]【】/]+/u)){
   for(const piece of seg.replace(DRINK_MODIFIER_SPLIT,' ').split(/\s+/u)){
    let cleaned=piece.replace(/牛奶/gu,'奶').trim();
    if(hasSpecificCoffee&&cleaned.length>2&&cleaned.endsWith('咖啡'))cleaned=cleaned.slice(0,-2);
    else if(hasSpecificCoffee&&cleaned==='咖啡')cleaned='';
    if(cleaned)tokens.push(cleaned);
   }
  }
 }
 return [...new Set(tokens)];
}
export function matchDrinkOrderPreset(presets:FoodPreset[],orderName:string):FoodPreset|undefined {
 const exact=matchFoodPreset(presets,orderName);
 if(exact)return exact;
 const orderCompact=compactDrinkText(orderName);
 if(!orderCompact||!DRINK_CORE.test(orderName))return undefined;
 const orderSugar=drinkSugarTag(orderName),orderMilk=drinkMilkTag(orderName),orderFlavors=drinkFlavorSet(orderName);
 const candidates=presets.filter(p=>{
  const combined=[p.brand??'',p.name,p.flavor??'',p.specification??'',...(p.aliases??[])].join(' ');
  if(!DRINK_CORE.test(combined))return false;
  if(p.aliases?.some(a=>compactDrinkText(a)===orderCompact))return true;
  const pSugar=drinkSugarTag(combined),pMilk=drinkMilkTag(combined),pFlavors=drinkFlavorSet(combined);
  if(pSugar&&pSugar!==orderSugar)return false;
  if(pMilk&&pMilk!==orderMilk)return false;
  if([...orderFlavors].some(f=>!pFlavors.has(f))||[...pFlavors].some(f=>!orderFlavors.has(f)))return false;
  const brand=compactDrinkText(p.brand??'');
  const coreStripped=compactDrinkText(p.name).replace(DRINK_MODIFIER_SPLIT,'').replace(/拿铁|奶茶|美式|卡布奇诺|馥芮白|摩卡|冷萃|咖啡|乌龙茶|绿茶|红茶|茉莉花茶|柠檬茶|冰红茶|果茶|无糖茶|纯茶|茶饮|酸奶|豆浆|豆奶|奶|燕麦奶|椰子水|椰汁|果汁|橙汁|苹果汁|气泡水|苏打水|矿泉水|纯净水|饮用水|柠檬水|电解质水|运动饮料|可乐|雪碧|芬达|七喜|汽水|碳酸饮料|蛋白饮/gu,'');
  if(!brand&&coreStripped.length<2)return false;
  const tokens=drinkIdentityTokens(p);
  return tokens.length>0&&tokens.every(tok=>orderCompact.includes(tok));
 });
 return candidates.length===1?candidates[0]:undefined;
}
export function foodProductId(preset:FoodPreset):string {
 if(preset.productId)return preset.productId;
 const key=[preset.brand??'',preset.name,preset.flavor??'',preset.specification??''].map(normalizeFoodName).join('|');
 let hash=2166136261;for(const c of key){hash^=c.codePointAt(0)!;hash=Math.imul(hash,16777619);}
 return `product-${(hash>>>0).toString(16).padStart(8,'0')}`;
}
export function foodPer100g(preset:FoodPreset):Macro {
 const b=labelBasisOf(preset),grams=b.unit==='g'?b.quantity:b.unit==='ml'&&preset.densityGramsPerMl?b.quantity*preset.densityGramsPerMl:undefined;
 if(!grams)throw new Error('标签不是克计量，缺少密度或每份克数，不能换算成每100g。');
 return macro(preset.perServing,100/grams);
}
// Physical pieces and multiples of a label serving are different units.
const estimatedBasis = /(?:估算|沿用.{0,10}估[计算]|未核对|非(?:官方|实测|包装|核对)|未(?:经)?确认.{0,5}包装|同类.{0,5}估算|推测值)/;
export function presetSource(preset:FoodPreset) {
 return preset.nutritionSource==='estimate'||estimatedBasis.test(preset.note??'') ? 'estimate' as const : 'label' as const;
}
export function isEstimatedNutrition(n:Ingredient['nutrition']) {
 return !!n && (n.source==='estimate'||!!n.reference||estimatedBasis.test(n.basis));
}
export function countUsesMass(item:Ingredient) {
 const n=item.nutrition;
 if(item.amount?.unit!=='serving'||(n?.perBasis && n.labelBasis?.unit!=='g'))return false;
 if(n?.provenance!=='preset')return true;
 if(item.servingKind)return item.servingKind==='count';
 // Compatibility with older records that did not separate pieces from label servings.
 return isEstimatedNutrition(n)||item.portionSource==='measured'||item.portionSource==='estimated'||
   /(?:碗|盒|块|粒|只|枚|根|个|盘|串|整份总重|可食熟重)/.test(item.assumption);
}
export function foodText(preset:FoodPreset) {
 return `${preset.brand?preset.brand+' ':''}${preset.name}${preset.flavor?' '+preset.flavor:''}${preset.specification?' '+preset.specification:''}：每份 ${foodServingLabel(preset)}（能量 ${preset.perServing.kcal} kcal，蛋白质 ${preset.perServing.protein} g，碳水 ${preset.perServing.carbs} g，脂肪 ${preset.perServing.fat} g）${presetSource(preset)==='estimate'?'；含估算数值，未核对完整包装':''}${preset.note?'。'+preset.note:''}`;
}
export function matchFoodPreset(presets:FoodPreset[],name:string,productId?:string):FoodPreset|undefined {
 if(productId){const found=presets.filter(p=>foodProductId(p)===productId);return found.length===1?matchFoodPreset(found,name):undefined;}
 const n=normalizeFoodName(name);if(!n)return;
 const exact=presets.filter(p=>{
  const names=[[p.brand??'',p.name,p.flavor??'',p.specification??''].join(''),...(p.aliases??[])];
  if(!p.flavor&&!p.specification)names.push(p.name);
  return names.some(value=>normalizeFoodName(value)===n);
 });
 return exact.length===1?exact[0]:undefined;
}
export function ingredientIdentity(item:Ingredient):string {return item.productId??`${normalizeFoodName(item.name)}|${item.foodState??'unknown'}|${item.compositionGroup??''}`;}
export function isDishTemplateIngredient(item: Ingredient): boolean {
 return /^(dish|recent):/.test(item.quickMealSourceId ?? '');
}
/** An explicit, single-drink order retains the merchant, recipe and size exactly as entered. */
export function standaloneDrinkName(text:string,items:readonly Ingredient[]):string|undefined {
 const name=text.trim();
 if(!name||name.length>80||/[\r\n+➕]|另加一|另点|外加|加点/u.test(name)||items.length!==1)return;
 const [item]=items;
 if(item.excludedFromTotal||item.role==='component'||item.role==='added_fat')return;
 const drink=name.split(/[,，;；]/u,1)[0].match(/拿铁|奶茶|美式|卡布奇诺|馥芮白|摩卡|咖啡|果茶|酸奶|豆浆|牛奶|果汁|气泡水|蛋白饮|latte|cappuccino|espresso/iu)?.[0];
 if(drink&&normalizeFoodName(name)!==drink.toLowerCase()&&item.name.toLowerCase().includes(drink.toLowerCase()))return name;
}
export function foodCandidatePreset(c:FoodCandidate):FoodPreset {
 const amount=c.latestAmount,basis=c.labelBasis;
 const quantity=amount.unit===basis.unit&&amount.low+amount.high>0?round((amount.low+amount.high)/2):basis.quantity;
 const mid=(r:Range)=>Math.round((r.low+r.high)/2*quantity/basis.quantity*10)/10;
 return {name:c.name,labelBasis:{quantity,unit:basis.unit},...(basis.unit==='g'?{servingGrams:quantity}:{}),
  ...(c.densityGramsPerMl?{densityGramsPerMl:c.densityGramsPerMl}:{}),nutritionSource:c.source==='label'?'label':'estimate',
  perServing:{kcal:mid(c.perBasis.kcal),protein:mid(c.perBasis.protein),carbs:mid(c.perBasis.carbs),fat:mid(c.perBasis.fat)}};
}
export function applyFoodPreset(item:Ingredient,preset:FoodPreset):Ingredient {
 const b=labelBasisOf(preset);let per100g:Macro|undefined;
 if(b.unit==='g'||b.unit==='ml'&&preset.densityGramsPerMl)per100g=foodPer100g(preset);
 return {...item,productId:foodProductId(preset),foodId:null,nutrition:{source:presetSource(preset),provenance:'preset',productId:foodProductId(preset),basis:`个人常用食物：${foodText(preset)}`,labelBasis:b,perBasis:macro(preset.perServing),...(per100g?{per100g}:{}),...(preset.densityGramsPerMl?{densityGramsPerMl:preset.densityGramsPerMl}:{})}};
}
// Recipes may contain several servings of the same food. Match each occurrence
// once, preferring a specific product/source and then the closest reported amount.
function matchMealItems(inputs: Ingredient[], previous: Ingredient[], presetFor: (i: Ingredient) => FoodPreset | undefined) {
 const matches = new Map<number, Ingredient>();
 const used = new Set<number>();
 if (!previous.some(item => item.userCorrected || isDishTemplateIngredient(item))) return { matches, used };
 const candidates: { input: number; prior: number; rank: number; distance: number }[] = [];
 for (const [input, item] of inputs.entries()) {
  const preset = presetFor(item);
  const product = item.productId ?? (preset && foodProductId(preset));
  const name = normalizeFoodName(item.name);
  const amount = ingredientAmount(item);
  // A shared generic catalog entry is not evidence for pairing two different dishes.
  const uniqueId = item.foodId !== null && inputs.filter(i => i.foodId === item.foodId).length === 1 &&
   previous.filter(i => i.foodId === item.foodId).length === 1;
  for (const [prior, saved] of previous.entries()) {
   if (!saved.userCorrected && !isDishTemplateIngredient(saved)) continue;
   if (product && saved.productId && product !== saved.productId) continue;
   if (item.compositionGroup && saved.compositionGroup && item.compositionGroup !== saved.compositionGroup) continue;
   if (item.role && saved.role && item.role !== saved.role) continue;
   if (item.foodState && item.foodState !== 'unknown' && saved.foodState && saved.foodState !== 'unknown' &&
    item.foodState !== saved.foodState) continue;
   const sameProduct = !!product && product === saved.productId;
   const sameName = name === normalizeFoodName(saved.name);
   const sameFood = item.foodId !== null && item.foodId === saved.foodId;
   if (!sameProduct && !sameName && !(sameFood && uniqueId)) continue;
   const sameSource = !!item.quickMealSourceId && item.quickMealSourceId === saved.quickMealSourceId;
   const sameGroup = !!item.compositionGroup && item.compositionGroup === saved.compositionGroup;
   const rank = (sameSource ? 16 : 0) + (sameProduct ? 8 : 0) + (sameGroup ? 4 : 0) +
    (sameName ? 2 : 0) + (sameFood ? 1 : 0);
   const before = ingredientAmount(saved);
   const distance = amount.unit === before.unit
    ? Math.abs(amount.low - before.low) + Math.abs(amount.high - before.high)
    : Infinity;
   candidates.push({ input, prior, rank, distance });
  }
 }
 candidates.sort((a,b) => b.rank - a.rank || a.distance - b.distance);
 for (const { input, prior } of candidates) {
  if (matches.has(input) || used.has(prior)) continue;
  matches.set(input, previous[prior]);
  used.add(prior);
 }
 return { matches, used };
}

export function prepareMealIngredients(ingredients:Ingredient[],presets:FoodPreset[],options:{previous?:Ingredient[];manual?:boolean;text?:string;attachHashes?:string[];trustedCopy?:boolean}={}):Ingredient[] {
 const orderName=standaloneDrinkName(options.text??'',ingredients);
 const orderPreset=orderName?matchDrinkOrderPreset(presets,orderName):undefined;
 const presetFor=(item:Ingredient)=>(!item.productId||orderPreset&&foodProductId(orderPreset)===item.productId?orderPreset:undefined)??matchFoodPreset(presets,item.name,item.productId);
 const prior=options.manual?[]:options.previous??[];
 const {matches,used}=matchMealItems(ingredients,prior,presetFor);
 const prepared=ingredients.map((input,index)=>{
  const matched=matches.get(index);
  const previous=matched?.userCorrected?matched:undefined;
  const template=matched&&!matched.userCorrected?matched:undefined;
  let item: Ingredient;
  if (options.manual) {
   item = isDishTemplateIngredient(input) && input.userCorrected === false ? {...input}
    : {...input, userCorrected:true, portionSource:input.portionSource ?? 'reported'};
  } else if (previous) {
   item = {...previous};
  } else {
   item = {...input, quickMealSourceId:template?.quickMealSourceId, userCorrected:template ? false : undefined};
  }
  if(!options.manual&&!previous&&item.portionSource==='measured'){
   const evidence=item.portionEvidence,amount=ingredientAmount(item),numbers=evidence?.match(/\d+(?:\.\d+)?/g)?.map(Number)??[];
   const verified=!!evidence&&!!options.text?.includes(evidence)&&/称|秤|实测|weigh/i.test(evidence)&&numbers.includes(amount.low)&&numbers.includes(amount.high);
   if(!verified)item={...item,portionSource:'estimated',portionEvidence:undefined};
  }
  const label=item.nutrition;
  const quotedText=!!label?.labelEvidence&&/\d/.test(label.labelEvidence)&&/(?:千卡|千焦|kcal|kJ|卡路里|蛋白质|脂肪|碳水|能量|热量)/i.test(label.labelEvidence)&&!!options.text?.includes(label.labelEvidence);
  const imageTrace=!!label?.labelEvidence&&/\d/.test(label.labelEvidence)&&!!label.labelAttachmentSha256&&!!options.attachHashes?.includes(label.labelAttachmentSha256);
  // Image evidence traces the OCR to an actual attachment, without claiming OCR verification.
  const currentLabel=!isEstimatedNutrition(label)&&label?.source==='label'&&label.provenance==='current'&&(quotedText||imageTrace);
  if(label?.source==='label'&&isEstimatedNutrition(label))item={...item,nutrition:{...label,source:'estimate'}};
  if((item.userCorrected || options.manual && isDishTemplateIngredient(item)) && (!!item.nutrition||item.foodId!==null)||currentLabel)return item;
  if(!previous && !options.manual && !options.trustedCopy && item.nutrition){
   const n=item.nutrition;
   // Provenance, product bindings and web references come only from this device.
   if(n.source==='label' || n.provenance || n.reference){
    item={...item,nutrition:{...n,source:'estimate',provenance:undefined,reference:undefined,
      labelEvidence:undefined,labelAttachmentSha256:undefined}};
   }
  }
  const p=presetFor(item);
  if(p){
   let nextItem=item;
   const pb=labelBasisOf(p);
   if(!options.manual&&(pb.unit==='ml'||pb.unit==='serving')&&!nextItem.amount&&nextItem.grams.high>0&&options.text&&new RegExp(`${nextItem.grams.low}\\s*(?:ml|毫升)`,'i').test(options.text)){
    nextItem={...nextItem,amount:{...nextItem.grams,unit:'ml'}};
   }
   if(!options.manual&&nextItem.amount?.unit==='serving'&&pb.unit==='g'){
    const explicitStandard=nextItem.servingKind==='standard'&&presetSource(p)==='label'&&
      /(?:按标签|标准份|标签份|每份|每袋|每包|每勺|按包装)/.test(options.text??'');
    const hasMass=nextItem.grams.low>0&&nextItem.grams.high>=nextItem.grams.low;
    if(explicitStandard)nextItem={...nextItem,servingKind:'standard'};
    else if(hasMass||nextItem.servingKind==='count'||presetSource(p)==='estimate')
      nextItem={...nextItem,servingKind:'count'};
   }
   const applied=applyFoodPreset(nextItem,p);
   if(!options.manual&&!ingredientScale(applied)&&applied.nutrition){
    const drink=isWaterBasedDrink(nextItem.name,`${p.brand??''} ${p.name}`);
    const amt=ingredientAmount(nextItem);
    if(drink&&(pb.unit==='g'&&amt.unit==='ml'||pb.unit==='ml'&&amt.unit==='g')){
     return {...applied,nutrition:{...applied.nutrition,densityGramsPerMl:1}};
    }
    if(drink&&pb.unit==='serving'&&(amt.unit==='ml'||amt.unit==='g')){
     const perServingMl=defaultDrinkServingMl([p.name,p.specification,p.note,...(p.aliases??[])].filter(Boolean).join(' '));
     const totalMl=Math.round(perServingMl*pb.quantity*100)/100;
     return {
      ...applied,
      nutrition:{
       ...applied.nutrition,
       source:'estimate' as const,
       basis:`${applied.nutrition.basis}（按每份约${perServingMl}ml换算）`,
       labelBasis:{quantity:totalMl,unit:'ml' as const},
       ...(amt.unit==='g'?{densityGramsPerMl:1}:{}),
      },
     };
    }
    if(ingredientScale(nextItem))return nextItem;
   }
   return applied;
  }
  if(!options.trustedCopy&&item.nutrition?.provenance==='manual')item={...item,nutrition:{...item.nutrition,provenance:undefined}};
  return item;
 });
 for (const [index,item] of prior.entries()) {
  if (item.userCorrected && item.quickMealSourceId && !used.has(index)) prepared.push({ ...item });
 }
 const whole=new Map(prepared.filter(i=>i.compositionGroup&&i.role==='whole_dish').map(i=>[i.compositionGroup!,i]));
 return prepared.map(i=>{
  const dish=i.compositionGroup?whole.get(i.compositionGroup):undefined;
  const redundant=dish&&dish!==i&&(i.role==='component'||i.role==='added_fat'&&dish.includesAddedFat===true);
  return {...i,excludedFromTotal:redundant?`已包含在“${dish.name}”整道菜估算中，避免重复计入`:undefined};
 });
}
export function ingredientAmount(item:Ingredient):Range&{unit:FoodUnit} {return item.amount??{...item.grams,unit:'g'};}
export function nutritionDisplay(item:Ingredient):{basis:string;values:Macro}|undefined {
 const n=item.nutrition;if(!n)return;
 if(n.perBasis&&n.labelBasis)return {basis:`每${n.labelBasis.quantity}${FOOD_UNIT_NAMES[n.labelBasis.unit]}`,values:n.perBasis};
 return n.per100g?{basis:'每100g',values:n.per100g}:undefined;
}
/** Ratio between consumed quantity and label basis; no implicit ml ↔ g conversion. */
export function ingredientScale(item:Ingredient):Range|null {
 const amount=ingredientAmount(item),n=item.nutrition;
 const basis=n?.perBasis&&n.labelBasis?n.labelBasis:{quantity:100,unit:'g' as const};
 let quantity:Range={low:amount.low,high:amount.high};
 if(amount.unit!==basis.unit){
  const density=n?.densityGramsPerMl;
  if(amount.unit==='serving'&&n?.provenance==='preset'&&!countUsesMass(item)&&!(basis.unit==='ml'&&item.servingKind==='count'))quantity={low:quantity.low*basis.quantity,high:quantity.high*basis.quantity};
  // The separate gram range describes the entire counted portion, not one item.
  // It can support a mass-based estimate while the original count remains intact.
  else if(amount.unit==='serving'&&basis.unit==='g'&&amount.low>0&&amount.high>0&&Number.isFinite(item.grams.low)&&Number.isFinite(item.grams.high)&&item.grams.low>0&&item.grams.high>=item.grams.low)quantity={...item.grams};
  else if(amount.unit==='ml'&&basis.unit==='g'&&density)quantity={low:quantity.low*density,high:quantity.high*density};
  else if(amount.unit==='g'&&basis.unit==='ml'&&density)quantity={low:quantity.low/density,high:quantity.high/density};
  else return null;
 }
 const fraction=item.consumedFraction??{low:1,high:1};
 return {low:quantity.low/basis.quantity*fraction.low,high:quantity.high/basis.quantity*fraction.high};
}
