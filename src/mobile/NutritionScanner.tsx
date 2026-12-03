import { useEffect, useState } from 'react';
import type { PhotoRef } from '../shared/device-sync';
import {
  FOOD_UNIT_NAMES,
  foodProductId,
  foodServingLabel,
  labelBasisOf,
} from '../shared/food';
import {
  kjToKcal,
  parseNutritionLabel,
  type OcrObservation,
} from '../shared/nutrition-label';
import { foodPresetToIngredient, scaleQuickIngredient } from '../shared/quick-meals';
import { validMemory } from '../shared/stats';
import type { FoodPreset, FoodUnit, Ingredient, Memory } from '../shared/types';
import type { PhoneJournalModel } from './journal';

type OcrCallResult = {
  cancelled?: boolean;
  observations?: OcrObservation[];
  previewUrl?: string;
  jpegBase64?: string;
};

export function NutritionLabelCard({
  model,
  mode,
  initialMemory,
  onClose,
  onSavedLibrary,
  onAddMealIngredient,
}: {
  model: PhoneJournalModel;
  mode: 'library' | 'meal';
  initialMemory?: Memory;
  onClose: () => void;
  onSavedLibrary?: (m: Memory) => void;
  onAddMealIngredient?: (ing: Ingredient, savedPhoto?: PhotoRef) => void;
}) {
  const initPreset = initialMemory?.food;
  const initBasis = initPreset ? labelBasisOf(initPreset) : { quantity: 100, unit: 'g' as FoodUnit };

  const [name, setName] = useState(initPreset?.name ?? '');
  const [brand, setBrand] = useState(initPreset?.brand ?? '');
  const [basisQty, setBasisQty] = useState(String(initBasis.quantity));
  const [basisUnit, setBasisUnit] = useState<FoodUnit>(initBasis.unit);
  const [kjInput, setKjInput] = useState('');
  const [kcalInput, setKcalInput] = useState(
    initPreset ? String(initPreset.perServing.kcal) : '',
  );
  const [proteinInput, setProteinInput] = useState(
    initPreset ? String(initPreset.perServing.protein) : '',
  );
  const [carbsInput, setCarbsInput] = useState(
    initPreset ? String(initPreset.perServing.carbs) : '',
  );
  const [fatInput, setFatInput] = useState(
    initPreset ? String(initPreset.perServing.fat) : '',
  );
  const [energyNote, setEnergyNote] = useState('');
  const [decimalNote, setDecimalNote] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [jpegBase64, setJpegBase64] = useState('');
  const [keepPhoto, setKeepPhoto] = useState(false);

  const [eatenQty, setEatenQty] = useState(String(initBasis.quantity));
  const [saveAlsoToLibrary, setSaveAlsoToLibrary] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const runOcr = async (method: 'ocrCamera' | 'ocrPick') => {
    setBusy(true);
    setError('');
    try {
      const res = await model.call<OcrCallResult>(method);
      if (res.cancelled) return;
      const parsed = parseNutritionLabel({ observations: res.observations ?? [] });
      setBasisQty(String(parsed.basis.quantity));
      setBasisUnit(parsed.basis.unit);
      setEatenQty(String(parsed.basis.quantity));
      if (parsed.energyKj !== null) setKjInput(String(parsed.energyKj));
      else setKjInput('');
      if (parsed.kcal !== null) setKcalInput(String(parsed.kcal));
      if (parsed.protein !== null) setProteinInput(String(parsed.protein));
      if (parsed.carbs !== null) setCarbsInput(String(parsed.carbs));
      if (parsed.fat !== null) setFatInput(String(parsed.fat));
      setEnergyNote(parsed.energyOriginalText ?? '');
      setDecimalNote(parsed.decimalRepairedWarning ?? '');
      setPreviewUrl(res.previewUrl ?? '');
      setJpegBase64(res.jpegBase64 ?? '');
      if (
        parsed.kcal === null &&
        parsed.protein === null &&
        parsed.carbs === null &&
        parsed.fat === null
      ) {
        setError('未识别到清晰的营养成分表数字，请对准包装背面表格重拍，或直接手动填写。');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const kcalNum = kcalInput === '' ? NaN : Number(kcalInput);
  const pNum = proteinInput === '' ? NaN : Number(proteinInput);
  const cNum = carbsInput === '' ? NaN : Number(carbsInput);
  const fNum = fatInput === '' ? NaN : Number(fatInput);
  const hasMacros =
    Number.isFinite(pNum) && Number.isFinite(cNum) && Number.isFinite(fNum);
  const atwater = hasMacros
    ? Math.round((pNum * 4 + cNum * 4 + fNum * 9) * 10) / 10
    : null;
  const crossCheckWarning =
    Number.isFinite(kcalNum) && atwater !== null && Math.abs(kcalNum - atwater) > Math.max(25, kcalNum * 0.18)
      ? `三大营养素折算约 ${atwater} kcal（4×蛋白 + 4×碳水 + 9×脂肪），与当前能量 ${kcalNum} kcal 相差较大，建议核对包装数字。`
      : '';

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('请填写食物名称（例如：明治醇壹牛乳）。');
      return;
    }
    const bQty = Number(basisQty);
    if (!Number.isFinite(bQty) || bQty <= 0 || bQty > 5000) {
      setError('请填写有效的标签基准数量。');
      return;
    }
    if (!Number.isFinite(kcalNum) || kcalNum < 0 || !hasMacros || pNum < 0 || cNum < 0 || fNum < 0) {
      setError('请核对能量（kcal）及蛋白质、碳水、脂肪克数。');
      return;
    }
    if ((basisUnit === 'g' || basisUnit === 'ml') && (pNum / bQty > 1 || cNum / bQty > 1 || fNum / bQty > 1)) {
      setError('营养素克数不能超过计量基准总重量，请检查小数点。');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const preset: FoodPreset = {
        name: trimmedName.slice(0, 80),
        ...(brand.trim() ? { brand: brand.trim().slice(0, 80) } : {}),
        labelBasis: { quantity: bQty, unit: basisUnit },
        ...(basisUnit === 'g' ? { servingGrams: bQty } : {}),
        nutritionSource: 'label',
        perServing: {
          kcal: Math.round(kcalNum * 10) / 10,
          protein: Math.round(pNum * 10) / 10,
          carbs: Math.round(cNum * 10) / 10,
          fat: Math.round(fNum * 10) / 10,
        },
      };
      preset.productId = foodProductId(preset);

      if (mode === 'library') {
        const saved = await model.savePersonalFood(preset, initialMemory?.id, true);
        onSavedLibrary?.(saved);
        onClose();
        return;
      }

      const consumeVal = Number(eatenQty);
      if (!Number.isFinite(consumeVal) || consumeVal <= 0 || consumeVal > 10000) {
        setError('请填写本次实际吃了多少。');
        return;
      }

      if (saveAlsoToLibrary) {
        await model.savePersonalFood(preset, undefined, true);
      }

      let savedPhoto: PhotoRef | undefined;
      if (keepPhoto && jpegBase64) {
        const out = await model.call<{ photo?: PhotoRef }>('savePhotoData', { jpegBase64 });
        savedPhoto = out.photo;
      }

      const baseIng = foodPresetToIngredient(preset);
      const ratio = consumeVal / bQty;
      const finalIng = scaleQuickIngredient(baseIng, ratio);
      if (savedPhoto && finalIng.nutrition) {
        finalIng.nutrition = {
          ...finalIng.nutrition,
          labelAttachmentSha256: savedPhoto.hash,
          labelEvidence: energyNote || '手机离线扫描营养成分表',
        };
      }
      onAddMealIngredient?.(finalIng, savedPhoto);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="quick-meal-box"
      aria-label="扫描或录入营养成分表"
      style={{ background: '#f6faf8', borderColor: '#abc8c0' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong>{initialMemory ? '编辑常用食物' : '扫营养成分表（离线 0 流量）'}</strong>
        <button type="button" className="text" disabled={busy} onClick={onClose}>
          关闭
        </button>
      </div>

      <div className="actions" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void runOcr('ocrCamera')}
        >
          拍照识表
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void runOcr('ocrPick')}
        >
          相册选图识表
        </button>
      </div>

      {previewUrl && (
        <div style={{ marginTop: 8 }}>
          <img
            src={previewUrl}
            alt="营养成分表预览"
            style={{ maxHeight: 130, borderRadius: 6, objectFit: 'contain' }}
          />
          {mode === 'meal' && jpegBase64 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '6px 0' }}>
              <input
                type="checkbox"
                checked={keepPhoto}
                onChange={(e) => setKeepPhoto(e.target.checked)}
              />
              <span style={{ fontSize: 13 }}>留存原图作为本餐附件依据</span>
            </label>
          )}
        </div>
      )}

      <div className="measure-fields">
        <label>
          食物名称
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如：明治醇壹牛乳"
          />
        </label>
        <label>
          品牌（选填）
          <input
            type="text"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            placeholder="如：明治 / 山姆"
          />
        </label>
      </div>

      <div className="measure-fields">
        <label>
          标签计量数量
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0.1"
            max="5000"
            value={basisQty}
            onChange={(e) => setBasisQty(e.target.value)}
          />
        </label>
        <label>
          计量单位
          <select
            className="coverage-select"
            value={basisUnit}
            onChange={(e) => setBasisUnit(e.target.value as FoodUnit)}
          >
            <option value="g">克 (g)</option>
            <option value="ml">毫升 (ml)</option>
            <option value="serving">份</option>
          </select>
        </label>
      </div>

      <div className="measure-fields">
        <label>
          能量（千焦 kJ，自动转大卡）
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            value={kjInput}
            placeholder="填 kJ 自动 ÷ 4.184"
            onChange={(e) => {
              const v = e.target.value;
              setKjInput(v);
              if (v !== '' && Number.isFinite(Number(v))) {
                const converted = kjToKcal(Number(v));
                setKcalInput(String(converted));
                setEnergyNote(`${v} kJ → 约 ${converted} kcal`);
              }
            }}
          />
        </label>
        <label>
          能量（大卡 kcal）
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            value={kcalInput}
            placeholder="如 203"
            onChange={(e) => setKcalInput(e.target.value)}
          />
        </label>
      </div>
      {energyNote && (
        <p className="muted" style={{ margin: '2px 0 6px', fontSize: 13 }}>
          {energyNote}
        </p>
      )}

      <div className="measure-fields">
        <label>
          蛋白质 (g)
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            value={proteinInput}
            onChange={(e) => setProteinInput(e.target.value)}
          />
        </label>
        <label>
          碳水化合物 (g)
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            value={carbsInput}
            onChange={(e) => setCarbsInput(e.target.value)}
          />
        </label>
        <label>
          脂肪 (g)
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            value={fatInput}
            onChange={(e) => setFatInput(e.target.value)}
          />
        </label>
      </div>

      {decimalNote && (
        <p style={{ margin: '6px 0', fontSize: 13, color: '#92400e' }} role="status">
          {decimalNote}
        </p>
      )}
      {crossCheckWarning && (
        <p
          style={{
            margin: '6px 0',
            padding: '8px 10px',
            borderRadius: 6,
            background: '#fff7ed',
            border: '1px solid #fdba74',
            color: '#9a3412',
            fontSize: 13,
          }}
          role="alert"
        >
          {crossCheckWarning}
        </p>
      )}

      {mode === 'meal' && (
        <>
          <label>
            本次吃了多少（{FOOD_UNIT_NAMES[basisUnit]}）
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min="0.1"
              max="10000"
              value={eatenQty}
              onChange={(e) => setEatenQty(e.target.value)}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '8px 0' }}>
            <input
              type="checkbox"
              checked={saveAlsoToLibrary}
              onChange={(e) => setSaveAlsoToLibrary(e.target.checked)}
            />
            <span style={{ fontSize: 14 }}>同时保存到「常用食物」，下次一键快选</span>
          </label>
        </>
      )}

      {error && <p role="alert">{error}</p>}

      <div className="actions" style={{ marginTop: 10 }}>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
          {busy ? '正在处理…' : mode === 'library' ? '保存常用食物' : '确认加入本餐'}
        </button>
      </div>
    </section>
  );
}

export function FoodLibraryPanel({
  model,
  sync,
  at,
}: {
  model: PhoneJournalModel;
  sync: () => Promise<void>;
  at?: string;
}) {
  const [foods, setFoods] = useState<Memory[]>([]);
  const [editing, setEditing] = useState<Memory | 'new' | null>(null);
  const [notice, setNotice] = useState('');

  const load = async () => {
    try {
      const merged = await model.mergedFoodMemories();
      setFoods(merged.filter((m) => m.kind === 'food' && m.food && validMemory(m)));
    } catch {
      /* Ignore initial load errors. */
    }
  };

  useEffect(() => {
    void load();
  }, [model, at]);

  return (
    <details className="phone-model">
      <summary>常用食物与营养表扫描（{foods.length}）</summary>
      <div>
        <p className="muted">
          拍包装背面营养成分表，本机离线自动将千焦（kJ）换算为大卡（kcal），保存后记饮食自动按真实标签计算，并同步到 Mac。
        </p>
        {editing ? (
          <NutritionLabelCard
            model={model}
            mode="library"
            initialMemory={editing === 'new' ? undefined : editing}
            onClose={() => setEditing(null)}
            onSavedLibrary={async (saved) => {
              setNotice(`已保存常用食物「${saved.food?.name ?? ''}」。`);
              await load();
              void sync().catch(() => {});
            }}
          />
        ) : (
          <button type="button" className="secondary" onClick={() => setEditing('new')}>
            + 扫营养成分表 / 新增常用食物
          </button>
        )}
        {notice && <p role="status">{notice}</p>}
        {foods.length > 0 && (
          <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
            {foods.slice(0, 30).map((m) => {
              const f = m.food!;
              return (
                <div
                  key={m.id}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: '#fff',
                    border: '1px solid #d5e4df',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: 14 }}>
                      {f.brand ? `${f.brand} ` : ''}
                      {f.name}
                    </strong>
                    <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                      每 {foodServingLabel(f)}：{f.perServing.kcal} kcal · 蛋白 {f.perServing.protein}g · 碳水{' '}
                      {f.perServing.carbs}g · 脂肪 {f.perServing.fat}g
                    </p>
                  </div>
                  <button type="button" className="text" onClick={() => setEditing(m)}>
                    修改
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}
