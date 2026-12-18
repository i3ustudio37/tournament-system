import type { RenderedChapter, RenderedRules } from '@/lib/rules/render-model';

export type RulesPrintSample = 'standard' | 'long' | 'unbroken' | 'tall-row';

const chapters = [
  ['一', '目的', '推廣石球運動，提供各縣市選手交流切磋的機會，提升競技水準。'],
  ['二', '主辦單位', '星森球友社'],
  ['三', '協辦單位', '星杏市石球協會、星杉市體育會、星雪市滾球委員會、星葉市石球協會'],
  ['四', '活動日期', '2026 年 12 月 7 日（日）'],
  ['五', '活動時間', '08:00 報到，08:30 開幕，09:00 開賽，預計 17:00 頒獎。'],
  ['六', '活動地點', '星灣運動園區競技場（共 10 面場地）'],
  ['七', '參賽資格與組隊方式', '每隊領隊、管理、教練各 1 人（可兼任），隊員 3–4 人。\n女子組限女性；青少年組限 2008 年 1 月 1 日以後出生；長青組限 1966 年 12 月 31 日以前出生。'],
  ['八', '報名注意事項', '報名截止日為 11 月 20 日，逾期不受理。每位選手限報一隊。\n報名後更換隊員，須於賽前一日 17:00 前通知大會。'],
  ['九', '競賽辦法', '公開組：預賽採瑞士制 3 輪，前 16 名進入單敗淘汰決賽。\n青少年組：預賽分 4 組單循環，各組前 2 名進入單敗淘汰決賽。\n比序：勝 → BHN → fBHN → 分差 → 得分 → 兩隊對戰'],
  ['十', '比賽規定', '每場先拿到 13 分的隊伍獲勝；每場限時 45 分鐘，時間到再打 1 局，同分加賽 1 局至分出勝負。\n比賽開始 10 分鐘後未到場的隊伍，判對手 13：0 獲勝。'],
  ['十一', '罰則', '違反運動精神或不服從裁判判決者，經裁判長確認後取消該場比賽資格。'],
  ['十二', '申訴', '對比賽結果有異議，須於該場比賽結束後 15 分鐘內，由領隊以書面向大會提出。'],
  ['十三', '獎勵', ''],
  ['十四', '附則', '本規程如有未盡事宜，由大會另行公布。'],
].map(([no, title, body], index): RenderedChapter => ({
  key: index === 12 ? 'awards' : `chapter-${index + 1}`, no, title, body, autoLines: [], appendix: false,
}));

export function rulesPrintFixture(sample: RulesPrintSample): RenderedRules {
  const rules = structuredClone(chapters);
  rules[12].awardRows = [
    { teams: '3–5 隊', places: '取 1 名' }, { teams: '6–8 隊', places: '取 2 名' },
    { teams: '9–15 隊', places: '取 3 名' }, { teams: '16 隊以上', places: '取 4 名' },
  ];
  rules[12].organizerLines = ['公開組：本組 17 隊，取前 4 名', '女子組：本組 6 隊，取前 2 名',
    '青少年組：本組 12 隊，取前 3 名', '長青組：本組 16 隊，取前 4 名'];
  if (sample === 'long') {
    rules[8].body += '\n' + Array.from({ length: 85 }, (_, index) =>
      `第 ${index + 1} 條：各隊應於開賽前到指定場地集合，並由領隊向裁判確認出賽名單。`,
    ).join('');
  }
  if (sample === 'unbroken') {
    rules[8].body = Array.from({ length: 170 }, (_, index) => `第${index + 1}次核對領隊到場及參賽名單`).join('');
  }
  if (sample === 'tall-row') {
    rules[12].awardRows.splice(1, 0, {
      teams: '表格隊數長列開始' + '參賽隊伍依實際報到人數核對分組'.repeat(72) + '表格隊數長列結束',
      places: '表格名額長列開始' + '頒獎名額由大會依本組實際參賽隊數指定'.repeat(81) + '表格名額長列結束',
    });
  }
  return { title: '星芽盃全國石球錦標賽', updatedAt: '2026-12-01T00:00:00Z', chapters: rules };
}
