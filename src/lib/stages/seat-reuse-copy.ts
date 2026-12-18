/** U2b approved operator copy, shared by both advancement entrypoints. */
export const SEAT_REUSE_COPY = {
  reuse: '沿用上次籤位',
  redraw: '重新抽籤',
  unchanged: '晉級名單和上次相同，所有隊伍都留在原籤位。',
  blocked: {
    bye: '上次抽到輪空的隊伍不在晉級名單裡，或不再是小組第一。',
    filler: '補位的隊伍和上次不同，或這次要抽籤才能決定補位。',
    unmatched: '有小組退出和新進晉級名單的隊數不一樣，對不上原本的籤位。',
  },
} as const;
