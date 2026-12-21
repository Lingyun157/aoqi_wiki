/* 奥奇 1v1 BP · 三类精灵池定义（浏览器与 Node 共用）
 *
 * 新规则把精灵分成三个独立池，BP 时按步骤类别取用：
 *   dragon 龙尊池：图3给的17个 SP 龙尊精灵（去掉「究」「极」两个形态），
 *                  一手资料见 assets/dragon-pool.png
 *   spirit 通灵池：职业为神通灵师/幻元师的精灵（通灵师系）
 *   other  其他池：既不属于龙尊池也不属于通灵池的其余精灵
 *
 * 三池互斥：一个精灵只可能属于其中一类。龙尊池用白名单硬指定（权威），
 * 通灵池按职业派生，其余归入其他池。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BPCategories = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 图3的19张卡去掉「万灵神冕·究(7319)」「万始归终·极(7532)」= 17 个
  // 「湮灭战神·雷」在数据里是「殛灭战神·雷」(9998)，同一定位。
  const DRAGON_IDS = [
    7666, // 至高王者·龙尊
    9998, // 殛灭战神·雷（图中写作「湮灭战神·雷」）
    7237, // 天刑圣裁·龙尊
    7355, // 恒规秩序·龙尊
    7078, // 终愿希望·夏因
    7580, // 断界终湮·路因加德
    7745, // 离阳龙魄·敖九
    7238, // 天刑罪裁·龙尊
    7264, // 初启神源·斐希司
    7170, // 星宙超神·龙尊
    6591, // 无尽天命·我自不休
    7545, // 圣意解神·赤
    6645, // 御界次元·龙尊
    6764, // 终骸噬神·薄伽丘
    7546, // 圣意解神·亦
    7403, // 虚构神权·奈非利塔
    7722  // 圣冕黄金·龙尊
  ];

  const DRAGON_SET = new Set(DRAGON_IDS);

  // 通灵师系：神通灵师、幻元师（幻元师是通灵师的进阶职业名）
  const SPIRIT_JOBS = new Set(['神通灵师', '幻元师']);
  function isSpiritJob(c) {
    if (!c) return false;
    if (SPIRIT_JOBS.has(c.job)) return true;
    return !!(c.specialJobs && c.specialJobs.includes('通灵师'));
  }

  function categoryOf(pet) {
    if (!pet) return null;
    const id = Number(pet.id);
    if (DRAGON_SET.has(id)) return 'dragon';
    if (isSpiritJob(pet)) return 'spirit';
    return 'other';
  }

  // 由角色数组构建三池的 ID 集合（供规则引擎校验）
  function buildPools(chars) {
    const dragon = new Set();
    const spirit = new Set();
    const other = new Set();
    for (const c of chars) {
      const id = Number(c.id);
      const cat = categoryOf(c);
      if (cat === 'dragon') dragon.add(id);
      else if (cat === 'spirit') spirit.add(id);
      else other.add(id);
    }
    return { dragon, spirit, other, all: new Set([...dragon, ...spirit, ...other]) };
  }

  const CAT_LABEL = { dragon: '龙尊', spirit: '通灵', other: '其他' };

  return {
    DRAGON_IDS, DRAGON_SET, SPIRIT_JOBS,
    isSpiritJob, categoryOf, buildPools, CAT_LABEL
  };
});
