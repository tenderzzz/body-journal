import type { CoachProfile, HealthRecord } from '../../src/shared/types';
import { computeStats } from '../../src/shared/stats';
import { journalDay as localDay } from '../../src/shared/dates';
import { trainingProgress, DEFAULT_SPLIT } from '../../src/shared/exercises';
export const DEFAULT_COACH: CoachProfile = {
  profile: '以用户明确提供的个人档案、目标及有日期的实际记录为准。',
  trainingRules:
    '滚动四分化：胸→背→肩→腿；只按已入档且明确完成的力量训练延续，跨周、跑步和休息不重置。每周约3–4次，常规60–75分钟，RIR 2–3。复合动作3–4个正式组、休息2–3分钟；孤立动作2–3组、休息60–90秒。主要动作逐级热身，热身不计正式组。双重渐进：先提升规范完成的次数，再小幅增重。不同器械和计重口径分开比较。异常关节痛、锐痛或加重的不适停止诱发动作，持续反复或影响生活时就医。轻松有氧以能完整交谈为参照；恢复和时间不足时减少负担。',
  feedbackRules:
    '简体中文。训练反馈先以“训练记录｜日期＋部位”为标题，用表格整理动作、重量、组次；结合本地统计比较同部位及同器械记录，给具体调整和下一次力量训练部位。最多追问一个关键问题。少套话，不反复生成整周计划。没有记录不是休息，未报疼痛或RIR不能据此认定没有疼痛或力竭。',
  weeklyRules:
    '周复盘由用户手动触发，分三部分：本周实际训练总结；延续最后一次已完成力量训练的下周滚动计划；3–5条调整重点。区分计划与实际，说明日志覆盖和缺失。计划约3–4次，不绑定固定星期；每个训练日给动作、重量选择、组次、休息、热身、渐进目标和必要替代。',
  originalText: '',
  reportedAt: new Date().toISOString(),
};
export function coachInstructions(profile: CoachProfile, question: string) {
  const weekly = /本周复盘|周复盘|每周复盘|下周计划|这周总结|本周总结/.test(question),
    training =
      weekly || /练|力量|健身|动作|RIR|组|配速|跑步|复盘|卧推|深蹲|胸|肩|下一次|下次安排/.test(question);
  return {
    mode: weekly ? 'weekly' : training ? 'training' : 'general',
    text: [
      profile.profile,
      training ? profile.trainingRules : '',
      weekly
        ? profile.weeklyRules
        : training
          ? profile.feedbackRules
          : '简洁回答，依据明确，必要时只问一个关键问题。',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
export function weeklyContext(
  records: HealthRecord[],
  zone: string,
  now = new Date(),
  split = DEFAULT_SPLIT,
) {
  const today = localDay(now.toISOString(), zone),
    d = new Date(`${today}T12:00:00Z`),
    offset = (d.getUTCDay() + 6) % 7,
    start = new Date(+d - offset * 86400000).toISOString().slice(0, 10),
    previous = new Date(Date.parse(`${start}T12:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
  const active = records.filter((r) => !r.deleted);
  const current = active.filter((r) => {
    const day = localDay(r.occurredAt, zone);
    return day >= start && day <= today;
  });
  const lastWeek = active.filter((r) => {
    const day = localDay(r.occurredAt, zone);
    return day >= previous && day < start;
  });
  return {
    start,
    end: today,
    current: computeStats(current, zone),
    previous: computeStats(lastWeek, zone),
    recordIds: current.map((r) => r.id),
    progress: trainingProgress(active, split),
    coverage: '仅统计已入档日志；无记录日期不能认定休息或未训练',
  };
}
export function looksLikeTrainingLog(text: string) {
  return (
    /\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}|\d+\s*(?:kg|公斤|千克).*\d+\s*[*x×]/i.test(text) &&
    /卧推|下拉|深蹲|哑铃|杠铃|卷腹|划船|推肩|侧平举/.test(text)
  );
}
