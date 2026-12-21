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

  // 通灵师系：只认「神通灵师」职业，或明确带「通灵师」标记的精灵。
  // 注意：幻元师本身不等于通灵师（如「奥秘栖心·小亚咪」是幻元师但无通灵师标记，
  // 属于其他池）；「诺雅/昆吾/弥娅」等虽是幻元师但带通灵师标记，仍算通灵师系。
  const SPIRIT_JOBS = new Set(['神通灵师']);
  function isSpiritJob(c) {
    if (!c) return false;
    if (SPIRIT_JOBS.has(c.job)) return true;
    return !!(c.specialJobs && c.specialJobs.includes('通灵师'));
  }

  // 同形态去重：通灵师里每只精灵有「钻石 / 黑金」两个形态，本质是同一只。
  // 按本名（"·"后一段）分组，只保留 id 最大的那只（黑金版），其余旧形态不参与 BP。
  // 该集合在 buildPools 时按当前角色数组计算；categoryOf 依赖它，故 buildPools
  // 必须在分类判定前调用（server.js / common.js 均已在加载池时调用）。
  let SPIRIT_EXCLUDED = new Set();

  function spiritBaseName(c) {
    const n = String((c && (c.displayName || c.name)) || '');
    const parts = n.split('·');
    return (parts.length > 1 ? parts[parts.length - 1] : n).trim();
  }

  function categoryOf(pet) {
    if (!pet) return null;
    const id = Number(pet.id);
    if (DRAGON_SET.has(id)) return 'dragon';
    if (SPIRIT_EXCLUDED.has(id)) return 'excluded'; // 旧形态（钻石版），不参与 BP
    if (isSpiritJob(pet)) return 'spirit';
    return 'other';
  }

  // 由角色数组构建三池的 ID 集合（供规则引擎校验）
  function buildPools(chars) {
    // 先计算通灵池同形态要排除的旧形态 id（每组保留 id 最大的黑金版）
    const groups = new Map();
    for (const c of chars) {
      if (!isSpiritJob(c)) continue;
      const key = spiritBaseName(c);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    SPIRIT_EXCLUDED = new Set();
    for (const arr of groups.values()) {
      if (arr.length <= 1) continue;
      let keeper = arr[0];
      for (const c of arr) if (Number(c.id) > Number(keeper.id)) keeper = c;
      for (const c of arr) if (c !== keeper) SPIRIT_EXCLUDED.add(Number(c.id));
    }

    const dragon = new Set();
    const spirit = new Set();
    const other = new Set();
    for (const c of chars) {
      const id = Number(c.id);
      const cat = categoryOf(c);
      if (cat === 'dragon') dragon.add(id);
      else if (cat === 'spirit') spirit.add(id);
      else if (cat === 'other') other.add(id);
    }
    return {
      dragon, spirit, other,
      excluded: new Set(SPIRIT_EXCLUDED),
      all: new Set([...dragon, ...spirit, ...other])
    };
  }

  const CAT_LABEL = { dragon: '龙尊', spirit: '通灵', other: '其他' };

  return {
    DRAGON_IDS, DRAGON_SET, SPIRIT_JOBS,
    isSpiritJob, spiritBaseName, categoryOf, buildPools, CAT_LABEL
  };
});
