/* ============================================================
   行业罗盘 · 行业地图（独立模块，不改动 app.js 的报告逻辑）
   ------------------------------------------------------------
   一条从上往下流的河：上游是「现在的我」，一条小船顺流
   而下；两岸按行业方向分成 8 段河岸，已经调研过的职业做成岸上
   的纸签。点纸签 → 右侧看这份报告的速览；点岸上的方向名字
   → 只看这一段河岸，并给出基于报告文本的「初步分析」。

   边界：这是概念地图，不是地理地图，也不按城市分区。没有经纬度、
   没有真实边界线，也不接地图服务；「方向」只是从报告里推断出来
   的行业赛道标签。数据来自 GET /api/map；后端没起时逐级降级到
   /api/reports、浏览器本地历史，最后才用演示数据，且会明确标注。
   ============================================================ */

(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  const clip = (value, limit) => {
    const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return text.length <= limit ? text : text.slice(0, limit - 1) + '…';
  };

  /* 画布是竖的：水从上往下流，两岸各放 4 段河岸。 */
  const W = 1200;
  const H = 1120;
  const RIVER_TOP = 30;
  const RIVER_BOTTOM = 1090;
  const FIELD_X = 34;
  const FIELD_RIGHT = 1166;
  const FIELD_H = 180;
  const FIELD_ROWS = [170, 400, 630, 860];
  const BANK_WIDTH = 18;
  const CARD_MAX_W = 330;
  const CARD_H = 42;
  const CARD_GAP = 50;
  const PER_SLOT = 2;
  const OVERRIDE_KEY = 'luopan_map_tracks';
  const DEMO = document.body.dataset.demo === 'map';
  const WIDE_MAP = window.matchMedia('(min-width: 1181px)');
  const PANEL_OPEN = new URLSearchParams(location.search).get('panel') === 'open';

  const TRACK_ORDER = ['企业用研与产品', '人力资源与企业职能', '考公考编与体制内',
                       '学校与教育系统', '心理服务与医疗健康', '文化创意与内容',
                       '灵活就业与平台', '待归类'];

  /* 每段河岸的纸张底色和深色标记色，按 TRACK_ORDER 排序。 */
  const FIELD_TONES = ['#A8DD91', '#D5B5F2', '#FFD07C', '#9EDCF7',
                       '#FFE584', '#BDE58B', '#FFB39E', '#D6DFD5'];
  const FIELD_INKS = ['#297B36', '#663A9C', '#995600', '#0E6D9E',
                      '#8A6100', '#3B751C', '#A33B28', '#4B584E'];
  const TRACK_EN = {
    '企业用研与产品': 'PRODUCT & RESEARCH',
    '人力资源与企业职能': 'HR & BUSINESS',
    '考公考编与体制内': 'PUBLIC SERVICE',
    '学校与教育系统': 'EDUCATION',
    '心理服务与医疗健康': 'MENTAL HEALTH',
    '文化创意与内容': 'CREATIVE & MEDIA',
    '灵活就业与平台': 'FLEXIBLE WORK',
    '待归类': 'UNSORTED',
  };

  /* 与 web/api.py 的 TRACK_DEFS 保持一致；只在接口不可用时兜底。 */
  const DEFAULT_TRACKS = [
    { key: '企业用研与产品', units: '互联网 · 用户研究 · 产品 · 数据',
      brief: '企业里的用研、产品与数据岗：入口看实习与作品，学历只是筛子；岗位随业务周期波动，校招窗口比社招窄。' },
    { key: '人力资源与企业职能', units: 'HR · 招聘 · 市场 · 财务 · 咨询',
      brief: '企业职能岗：实习经历与业务结果优先，证书不是捷径；招聘、销售等模块压力大，稳定性要看行业与公司规模。' },
    { key: '考公考编与体制内', units: '公务员 · 选调 · 事业编 · 街道',
      brief: '入口靠公告与考试，时间节点和专业目录往往先于能力；岗位与城市强绑定，基层岗位的事务量要提前看清。' },
    { key: '学校与教育系统', units: '中小学 · 高校 · 教研 · 教育机构',
      brief: '教师、辅导员与教研岗：教资、编制与学历是常见硬门槛，需求受政策与学龄人口影响，校内实习是最有效的敲门砖。' },
    { key: '心理服务与医疗健康', units: '心理咨询 · 医院 · 康复',
      brief: '心理与健康服务岗：执照、受训时长与伦理边界是硬约束，培养周期长，个案积累通常比证书更值钱。' },
    { key: '文化创意与内容', units: '内容 · 设计 · 传媒 · 虚拟偶像',
      brief: '内容与创意岗：作品集是主要凭证，收入随项目波动；行业热度不等于岗位数量，先看真实招聘量。' },
    { key: '灵活就业与平台', units: '平台 · 个体 · 自由职业',
      brief: '平台与个体经营：进入容易但保障要自己补，收入与议价能力是关键变量，适合先做一段田野再决定要不要长期做。' },
    { key: '待归类', units: '方向尚未成形',
      brief: '报告没有给出清晰的行业方向，或调研对象横跨多条路径。可以在报告速览里手动改归类，或重新做一次更聚焦的调研。' },
  ];

  /* ?demo=map 时用的示例，只为看版式；真实运行不会加载。 */
  const DEMO_ITEMS = [
    { run_id: 'demo-1', industry: '中学心理教师', track: '学校与教育系统', starred: true,
      verdict: '值得进，但只适合把测量与 AI 做成作品、能接受行政占比过半的人', sources: 8, gaps: 5,
      generated_at: '2026-12-08 20:16', track_basis: '标题与规划里的关键词：教师',
      track_confidence: 'high', track_alternatives: ['心理服务与医疗健康'], search_mode: 'precise',
      scope_note: '基础教育（中学心理健康教育）',
      key_numbers: [{ label: '全国平均月薪', value: '11080 元' }, { label: '1 年以下月薪', value: '9298 元' }],
      top_actions: ['大二暑假前进校心理中心实习两周', '大三上拿下高级中学教师资格证', '90 天内完成一次小样本测评并写出成品报告'],
      cautions: ['日常以填表、迎检与危机待命为主', '四区编制岗竞争集中，学历门槛须逐条查公告', '全国混合样本薪资不能当北京编制岗起薪'],
      track_clues: ['中学心理教师的日常以筛查、台账与迎检为主，咨询只占很小一部分。',
                    '公办校招聘通常要求教师资格证与心理学相关专业，北京四区还会看学历与校内实习。'] },
    { run_id: 'demo-2', industry: '人力资源管理', track: '人力资源与企业职能',
      verdict: '可进，但须先实习验证抗压边界，别把证书当捷径', sources: 15, gaps: 3,
      generated_at: '2026-12-08 19:31', track_basis: '标题与规划里的关键词：人力资源',
      track_confidence: 'high', track_alternatives: ['企业用研与产品'], search_mode: 'precise', scope_note: '',
      key_numbers: [{ label: '来源', value: '15 篇' }],
      top_actions: ['先做一段 HR 实习验证抗压边界', '把心理学 + AI 背景落到一份数据分析作品', '别先花钱考一堆证书'],
      cautions: ['招聘岗高压、可替代性强', '证书不是捷径'],
      track_clues: ['企业 HR 的入口多是实习转正，招聘模块门槛最低、强度也最高。',
                    '人力资源管理师证书不是硬门槛，面试更看招聘或员工关系的实操。'] },
    { run_id: 'demo-3', industry: '高校专职辅导员', track: '学校与教育系统',
      verdict: '公办本科需读研，本科先入合同制岗，5 年内事务层能力会被替代', sources: 14, gaps: 2,
      generated_at: '2026-12-06 16:34', track_basis: '标题与规划里的关键词：辅导员',
      track_confidence: 'high', track_alternatives: ['考公考编与体制内'], search_mode: 'precise', scope_note: '',
      key_numbers: [{ label: '师生比', value: '不低于 1:200' }],
      top_actions: ['尽早进入学工系统做兼职辅导员', '确认目标院校层次与党员要求', '把心理健康教育做成第二专长'],
      cautions: ['事务性工作占 60% 以上', '编制口径差异极大'],
      track_clues: ['专职辅导员通常要求党员与学生干部经历，公办本科大多把硕士当门槛。',
                    '日常事务占六成以上，编制内与合同制的待遇差要逐校核对。'] },
    { run_id: 'demo-4', industry: '互联网用户研究', track: '企业用研与产品',
      verdict: '值得试，但先做一段真实用研实习；校招名额少，作品集比证书有用', sources: 9, gaps: 4,
      generated_at: '2026-12-09 18:20', track_basis: '标题与规划里的关键词：用户研究',
      track_confidence: 'high', track_alternatives: ['人力资源与企业职能'], search_mode: 'precise',
      scope_note: '互联网与消费电子公司的用户研究岗位',
      key_numbers: [{ label: '一线起薪', value: '12–18k/月' }],
      top_actions: ['先做一段 8 周以上的用研实习', '把一次完整研究写成可展示的作品', '补上问卷与访谈的抽样方法'],
      cautions: ['岗位集中在有成熟产品线的公司，校招名额通常个位数', '业务收缩时用研是第一批被砍的预算'],
      track_clues: ['用户研究岗集中在有成熟产品线的公司，校招名额通常个位数。',
                    '面试会追问你独立做过的研究：怎么定义问题、怎么抽样、结论怎么落地。'] },
    { run_id: 'demo-5', industry: '虚拟偶像', track: '文化创意与内容',
      verdict: '虚拟偶像非技术行业，用户研究岗是窄门，需作品集破局', sources: 12, gaps: 3,
      generated_at: '2026-12-09 17:33', track_basis: '标题与规划里的关键词：虚拟偶像',
      track_confidence: 'high', track_alternatives: [], search_mode: 'precise', scope_note: '',
      key_numbers: [], top_actions: ['把用户研究做成可展示的作品', '找一段内容行业实习验证兴趣', '别把行业热度当岗位数量'],
      cautions: ['岗位数量远小于行业声量', '技术门槛与内容门槛是两回事'],
      track_clues: ['虚拟偶像的岗位集中在运营、内容与技术美术，并不存在纯「追星」的岗位。',
                    '行业声量大于招聘量，中小团队的项目周期往往很短。'] },
    { run_id: 'demo-6', industry: '书法教师', track: '学校与教育系统',
      verdict: '书法教师是低门槛、慢回报的课时型岗位，先攒授课时长再谈薪资', sources: 8, gaps: 4,
      generated_at: '2026-12-06 16:36', track_basis: '标题与规划里的关键词：教师',
      track_confidence: 'high', track_alternatives: ['文化创意与内容'], search_mode: 'precise', scope_note: '',
      key_numbers: [], top_actions: ['先攒够可写进简历的授课时长', '按城市逐个核对机构课时费', '准备一份教学作品集'],
      cautions: ['起薪公开数据缺失', '课时型岗位收入随排课波动'],
      track_clues: ['书法教师的主要入口是教资加试课，公办校与培训机构是两条不同的路。',
                    '机构课时费差异很大，收入随排课量波动。'] },
    { run_id: 'demo-7', industry: '区级机关公务员', track: '考公考编与体制内', starred: true,
      verdict: '专业目录能报的岗位比想象中窄，先查职位表再决定要不要备考', sources: 11, gaps: 3,
      generated_at: '2026-12-09 18:42', track_basis: '标题与规划里的关键词：公务员',
      track_confidence: 'high', track_alternatives: ['学校与教育系统'], search_mode: 'precise', scope_note: '',
      key_numbers: [{ label: '平均竞争比', value: '约 60:1' }],
      top_actions: ['先按专业目录筛出可报岗位', '大三省考先完整练一套真题', '把申论素材按主题攒成自己的库'],
      cautions: ['应届身份只有一次，岗位选择比分数更关键', '基层岗位的服务期与调动限制要提前看清'],
      track_clues: ['区级机关岗位多数要求本科及以上，心理学能报的职位集中在少数综合管理岗。',
                    '应届生身份和基层服务期是两条硬约束，报名前要先看职位表备注。'] },
    { run_id: 'demo-8', industry: '心理咨询师', track: '心理服务与医疗健康',
      verdict: '长周期、慢回报，先确认自己愿意做够受训时长再投入', sources: 10, gaps: 4,
      generated_at: '2026-12-09 18:05', track_basis: '标题与规划里的关键词：心理咨询',
      track_confidence: 'high', track_alternatives: ['学校与教育系统'], search_mode: 'precise', scope_note: '',
      key_numbers: [{ label: '成熟咨询师时薪', value: '300–800 元' }],
      top_actions: ['先完成一个系统的长程培训', '找机构做见习并积累督导下的个案时长', '算清楚 3 年内的培训与督导成本'],
      cautions: ['证书不等于执业能力，个案时长与督导才是门槛', '前期收入低，靠兼职养主业很常见'],
      track_clues: ['心理咨询师的执业能力看受训背景、个案时长与督导记录，不是单看一张证书。',
                    '机构分成比例和客源稳定性，决定了新手前两年的真实收入。'] },
    { run_id: 'demo-9', industry: '美团外卖员', track: '灵活就业与平台',
      verdict: '别把外卖员当职业，用两周田野换认知，主攻研究作品', sources: 7, gaps: 2,
      generated_at: '2026-12-09 17:21', track_basis: '标题与规划里的关键词：外卖',
      track_confidence: 'high', track_alternatives: [], search_mode: 'precise', scope_note: '',
      key_numbers: [], top_actions: ['用两周田野访谈换真实认知', '把观察写成一份研究作品', '重新定义要调研的目标岗位'],
      cautions: ['平台规则变动快', '不构成清晰的职业发展路径'],
      track_clues: ['骑手收入由单价、单量与罚款共同决定，平台规则变动会直接影响到手工资。',
                    '这条路径几乎没有向上的职业阶梯，更适合当一段短期田野。'] },
  ];

  const state = {
    rawItems: [],
    items: [],
    tracks: [],
    activeTrack: '',
    activeRun: '',
    forceRun: '',
    query: '',
    hoverRun: '',
    overrides: {},
    source: 'api',
    loaded: false,
    dirty: true,
    bound: false,
    panelOpen: PANEL_OPEN || WIDE_MAP.matches,
    profile: {},
    activeGrowth: '',
  };

  /* ---------------- 数据 ---------------- */

  function readOverrides() {
    try {
      const raw = JSON.parse(localStorage.getItem(OVERRIDE_KEY) || '{}');
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch { return {}; }
  }

  function writeOverrides() {
    try { localStorage.setItem(OVERRIDE_KEY, JSON.stringify(state.overrides)); } catch { /* 存不下就算了 */ }
  }

  function applyOverrides(items) {
    return items.map((item) => {
      const override = state.overrides[item.run_id] || {};
      return {
        ...item,
        track: override.track || item.track || '待归类',
        overridden: Boolean(override.track),
      };
    });
  }

  function normalize(item) {
    return {
      run_id: String(item.run_id || ''),
      industry: clip(item.industry || '未命名职业', 24),
      verdict: clip(item.verdict || item.summary || '', 130),
      track: item.track || '待归类',
      track_basis: item.track_basis || '报告里没有给出清晰的行业方向',
      track_confidence: item.track_confidence || 'low',
      track_alternatives: Array.isArray(item.track_alternatives) ? item.track_alternatives.slice(0, 2) : [],
      track_clues: Array.isArray(item.track_clues) ? item.track_clues.slice(0, 2) : [],
      scope_note: clip(item.scope_note || '', 110),
      key_numbers: Array.isArray(item.key_numbers) ? item.key_numbers.slice(0, 3) : [],
      top_actions: Array.isArray(item.top_actions) ? item.top_actions.slice(0, 3) : [],
      cautions: Array.isArray(item.cautions) ? item.cautions.slice(0, 3) : [],
      best_for: Array.isArray(item.best_for) ? item.best_for.slice(0, 2) : [],
      not_for: Array.isArray(item.not_for) ? item.not_for.slice(0, 2) : [],
      sources: Number(item.sources) || 0,
      gaps: Number(item.gaps) || 0,
      starred: Boolean(item.starred),
      generated_at: String(item.generated_at || ''),
      roles: Array.isArray(item.roles) ? item.roles.slice(0, 4) : [],
      clusters: Array.isArray(item.clusters) ? item.clusters.slice(0, 4) : [],
      search_mode: item.search_mode || 'precise',
    };
  }

  function countDefs(defs, field) {
    const counts = {};
    state.items.forEach((item) => {
      const key = item[field] || '';
      counts[key] = (counts[key] || 0) + 1;
    });
    return defs.map((entry) => ({ ...entry, count: counts[entry.key] || 0 }));
  }

  function sortDefs(defs, order) {
    const sorted = [];
    order.forEach((key) => {
      const found = defs.find((entry) => entry.key === key);
      if (found) sorted.push(found);
    });
    defs.forEach((entry) => { if (!sorted.includes(entry)) sorted.push(entry); });
    return sorted.slice(0, TRACK_ORDER.length);
  }

  const DEMO_PROFILE = {
    stage: '大二',
    major: '心理学',
    school: '985/211',
    city: '北京',
    goal: '还没定',
    constraints: '不接受高压工作',
  };

  /* 成长桥：从上游到下游，依次是本科阶段最关键的五个节点。 */
  const GROWTH_STEPS = [
    {
      id: 'research', short: '本基', label: '本科生科研（本基）', y: 150,
      node: '本基 / 大创 / 进组',
      description: '先把一个能交付的小研究做完整：问题、数据、代码或访谈记录、一页结论。',
      actions: ['找一位愿意收本科生的老师，问清每周能投入的时间', '把课程论文改成一个小研究计划，争取立项或进组'],
    },
    {
      id: 'intern', short: '实习', label: '实习 / 见习', y: 365,
      node: '学校心理中心 / 企业用研 / 咨询机构',
      description: '用真实工作验证自己是否接受这条路的日常、强度和反馈方式。',
      actions: ['优先找有带教、有书面反馈的岗位', '把一次完整任务写成作品或复盘，不只写“参加过”'],
    },
    {
      id: 'grad', short: '保研', label: '保研 / 考研', y: 600,
      node: '推免 / 统考 / 申请',
      description: '把成绩、科研、实习与推荐信放到同一条时间线上，决定升学还是直接就业。',
      actions: ['查目标院校近三年推免/统考要求与时间线', '把科研和实习整理成可复用的材料包'],
    },
    {
      id: 'thesis', short: '论文', label: '毕业论文', y: 835,
      node: '开题 / 数据 / 写作 / 答辩',
      description: '尽量把前面做过的小研究、实习项目或作品复用成毕业论文，而不是重新开一条线。',
      actions: ['先定一个能拿到数据的小问题', '提前约导师确认时间表与最低交付标准'],
    },
    {
      id: 'career', short: '求职', label: '求职 / 入编', y: 1070,
      node: '校招 / 编制 / 执业',
      description: '按目标城市和目标岗位准备作品集、资格与投递节奏；政策与门槛以当年公告为准。',
      actions: ['先列 20 个真实岗位，记录学历、资格、经验三项硬门槛', '把科研、实习和论文整理成一页简历与作品集'],
    },
  ];

  function growthPlan(profile) {
    const stage = String((profile && profile.stage) || '').trim();
    let current = 0;
    if (/已毕业|已工作|工作/.test(stage)) current = GROWTH_STEPS.length;
    else if (/大四|本科毕业/.test(stage)) current = 3;
    else if (/大三/.test(stage)) current = 1;
    else if (/大二|大一/.test(stage)) current = 0;
    else if (/研|硕士|博士/.test(stage)) current = 3;
    const steps = GROWTH_STEPS.map((step, index) => ({
      ...step,
      index,
      status: index < current ? 'done'
        : index === current ? 'current'
          : index === current + 1 ? 'next' : 'future',
    }));
    return {
      steps,
      current,
      stage: stage || '阶段未填',
      estimated: !stage,
    };
  }

  function demoPayload() {
    return {
      items: DEMO_ITEMS,
      tracks: DEFAULT_TRACKS,
      profile: DEMO_PROFILE,
      source: 'demo',
    };
  }

  async function fetchMap() {
    try {
      const response = await fetch('/api/map', { cache: 'no-store' });
      if (!response.ok) return null;
      const data = await response.json();
      if (!data || !Array.isArray(data.items)) return null;
      return {
        items: data.items,
        tracks: Array.isArray(data.tracks) && data.tracks.length ? data.tracks : DEFAULT_TRACKS,
        profile: data.profile && typeof data.profile === 'object' ? data.profile : {},
        source: 'api',
      };
    } catch { return null; }
  }

  async function fetchReportsFallback() {
    try {
      const response = await fetch('/api/reports', { cache: 'no-store' });
      if (!response.ok) return null;
      const data = await response.json();
      if (!data || !Array.isArray(data.items)) return null;
      return {
        items: data.items.map((item) => ({
          run_id: item.run_id,
          industry: item.industry,
          verdict: item.summary || '',
          generated_at: (item.stats || {}).generated_at || '',
          sources: (item.stats || {}).sources || 0,
          starred: Boolean(item.starred),
          track: '待归类',
          track_basis: '地图接口不可用，未做行业方向推断',
          track_confidence: 'low',
        })),
        tracks: DEFAULT_TRACKS,
        source: 'reports',
      };
    } catch { return null; }
  }

  function localFallback() {
    try {
      const raw = JSON.parse(localStorage.getItem('luopan_history') || '[]');
      if (!Array.isArray(raw) || !raw.length) return null;
      return {
        items: raw.map((item) => ({
          run_id: item.run_id,
          industry: item.industry,
          verdict: item.verdict || '',
          generated_at: item.generated_at || '',
          sources: item.sources || 0,
          starred: Boolean(item.starred),
          track: '待归类',
          track_basis: '离线记录，未做行业方向推断',
          track_confidence: 'low',
        })),
        tracks: DEFAULT_TRACKS,
        source: 'local',
      };
    } catch { return null; }
  }

  async function load() {
    let payload;
    if (DEMO) payload = demoPayload();
    else {
      payload = await fetchMap();
      if (!payload) payload = await fetchReportsFallback();
      if (!payload) payload = localFallback();
      // 完全连不上后端（例如直接双击 index.html 离线打开）时也别给一张空地图，
      // 用演示数据把版式撑起来，并把这件事明确写在面板上。
      if (!payload) payload = { ...demoPayload(), source: 'offline-demo' };
    }
    state.source = payload.source;
    state.profile = payload.profile && typeof payload.profile === 'object' ? payload.profile : {};
    state.rawItems = (payload.items || []).map(normalize).filter((item) => item.run_id);
    state.items = applyOverrides(state.rawItems);
    state.tracks = countDefs(sortDefs(payload.tracks || DEFAULT_TRACKS, TRACK_ORDER), 'track');
    state.loaded = true;
    state.dirty = false;
  }

  function defs() { return state.tracks; }

  /* ---------------- 几何：一条河、两岸、纸签 ---------------- */

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const fmt = (value) => Number(value).toFixed(1);

  function riverAt(y) {
    const t = clamp((y - RIVER_TOP) / (RIVER_BOTTOM - RIVER_TOP), 0, 1);
    // 比旧版更宽、更蜿蜒一点：河面在页面里更有存在感，也让两岸细节铺得开。
    const x = 600 + 66 * Math.sin(t * Math.PI * 2.05 + 0.35) - 20 * t;
    const half = 78 + 96 * Math.sin(Math.PI * t) + 28 * t;
    return { t, x, half, left: x - half, right: x + half };
  }

  function riverSidePoints(side, offset = 0, step = 12) {
    const points = [];
    for (let y = RIVER_TOP - 24; y <= RIVER_BOTTOM + 24; y += step) {
      const r = riverAt(y);
      points.push([r.x + side * (r.half + offset), y]);
    }
    return points;
  }

  function pathFromPoints(points, close = false) {
    if (!points.length) return '';
    const body = `M ${points.map(([x, y]) => `${fmt(x)} ${fmt(y)}`).join(' L ')}`;
    return close ? `${body} Z` : body;
  }

  function smoothPath(points) {
    if (points.length < 2) return '';
    let d = `M ${fmt(points[0][0])} ${fmt(points[0][1])}`;
    for (let i = 1; i < points.length - 1; i += 1) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[i + 1];
      d += ` Q ${fmt(x1)} ${fmt(y1)} ${fmt((x1 + x2) / 2)} ${fmt((y1 + y2) / 2)}`;
    }
    const last = points[points.length - 1];
    return `${d} L ${fmt(last[0])} ${fmt(last[1])}`;
  }

  function smoothClosedPath(points) {
    if (points.length < 3) return pathFromPoints(points, true);
    const n = points.length;
    let d = `M ${fmt(points[0][0])} ${fmt(points[0][1])}`;
    for (let i = 0; i < n; i += 1) {
      const [x0, y0] = points[(i - 1 + n) % n];
      const [x1, y1] = points[i];
      const [x2, y2] = points[(i + 1) % n];
      const [x3, y3] = points[(i + 2) % n];
      const c1x = x1 + (x2 - x0) / 6;
      const c1y = y1 + (y2 - y0) / 6;
      const c2x = x2 - (x3 - x1) / 6;
      const c2y = y2 - (y3 - y1) / 6;
      d += ` C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(x2)} ${fmt(y2)}`;
    }
    return `${d} Z`;
  }

  function riverPolygon() {
    const left = riverSidePoints(-1);
    const right = riverSidePoints(1).reverse();
    return smoothClosedPath([...left, ...right]);
  }

  function riverInnerPolygon(scale) {
    const left = [];
    const right = [];
    for (let y = RIVER_TOP - 24; y <= RIVER_BOTTOM + 24; y += 12) {
      const r = riverAt(y);
      left.push([r.x - r.half * scale, y]);
      right.push([r.x + r.half * scale, y]);
    }
    return smoothClosedPath([...left, ...right.reverse()]);
  }

  function riverCenterPath() {
    const points = [];
    for (let y = RIVER_TOP + 30; y <= RIVER_BOTTOM - 10; y += 36) {
      const r = riverAt(y);
      points.push([r.x, y]);
    }
    return smoothPath(points);
  }

  function riverFlowPath(fraction, start = RIVER_TOP + 18, end = RIVER_BOTTOM - 6) {
    const points = [];
    for (let y = start; y <= end; y += 34) {
      const r = riverAt(y);
      points.push([r.x + r.half * fraction, y]);
    }
    return smoothPath(points);
  }

  function bankStripPolygon(side, width = BANK_WIDTH) {
    const inner = riverSidePoints(side, 0);
    const outer = riverSidePoints(side, width);
    return smoothClosedPath([...inner, ...outer.reverse()]);
  }

  function rand(index, salt) {
    const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
    return value - Math.floor(value);
  }

  function quadPoint(x1, y1, cx, cy, x2, y2, t) {
    const mt = 1 - t;
    return [
      mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
      mt * mt * y1 + 2 * mt * t * cy + t * t * y2,
    ];
  }

  /* 每段河岸：左右交替，上下 4 排；河岸的内侧边贴着河水的边缘。 */
  function fieldRect(index) {
    const row = Math.min(Math.floor(index / 2), FIELD_ROWS.length - 1);
    const side = index % 2 === 0 ? 'left' : 'right';
    const y = FIELD_ROWS[row];
    const mid = riverAt(y + FIELD_H / 2);
    if (side === 'left') {
      const right = mid.left + BANK_WIDTH;
      return {
        x: FIELD_X, y, w: right - FIELD_X, h: FIELD_H, side,
        tone: FIELD_TONES[index] || '#EDEADF', ink: FIELD_INKS[index] || '#7C817B',
      };
    }
    const left = mid.right - BANK_WIDTH;
    return {
      x: left, y, w: FIELD_RIGHT - left, h: FIELD_H, side,
      tone: FIELD_TONES[index] || '#EDEADF', ink: FIELD_INKS[index] || '#7C817B',
    };
  }

  function fieldCardWidth(rect) {
    return Math.min(CARD_MAX_W, rect.w - 32);
  }

  function fieldCardLeft(rect, width) {
    return rect.side === 'left' ? rect.x + 16 : rect.x + rect.w - 16 - width;
  }

  function fieldShape(rect) {
    const { x, y, w, h, side } = rect;
    const rad = 22;
    const inner = [];
    for (let yy = y; yy <= y + h; yy += 8) {
      const r = riverAt(yy);
      inner.push([side === 'left' ? r.left + BANK_WIDTH : r.right - BANK_WIDTH, yy]);
    }
    if (inner[inner.length - 1][1] < y + h) {
      const r = riverAt(y + h);
      inner.push([side === 'left' ? r.left + BANK_WIDTH : r.right - BANK_WIDTH, y + h]);
    }
    const points = inner.map(([px, py]) => `${fmt(px)} ${fmt(py)}`).join(' L ');
    if (side === 'left') {
      return `M ${fmt(x + rad)} ${fmt(y)}` +
        ` Q ${fmt(x + w * 0.3)} ${fmt(y - 4)} ${fmt(x + w * 0.55)} ${fmt(y - 1)}` +
        ` L ${points}` +
        ` Q ${fmt(x + w * 0.35)} ${fmt(y + h + 4)} ${fmt(x + rad)} ${fmt(y + h)}` +
        ` Q ${fmt(x)} ${fmt(y + h)} ${fmt(x)} ${fmt(y + h - rad)}` +
        ` L ${fmt(x)} ${fmt(y + rad)}` +
        ` Q ${fmt(x)} ${fmt(y)} ${fmt(x + rad)} ${fmt(y)} Z`;
    }
    return `M ${fmt(x + w - rad)} ${fmt(y)}` +
      ` Q ${fmt(x + w * 0.7)} ${fmt(y - 4)} ${fmt(x + w * 0.45)} ${fmt(y - 1)}` +
      ` L ${points}` +
      ` Q ${fmt(x + w * 0.65)} ${fmt(y + h + 4)} ${fmt(x + w - rad)} ${fmt(y + h)}` +
      ` Q ${fmt(x + w)} ${fmt(y + h)} ${fmt(x + w)} ${fmt(y + h - rad)}` +
      ` L ${fmt(x + w)} ${fmt(y + rad)}` +
      ` Q ${fmt(x + w)} ${fmt(y)} ${fmt(x + w - rad)} ${fmt(y)} Z`;
  }

  /* ---------------- 布局：把报告放到河岸上，算出纸签位置 ---------------- */

  function layout() {
    const totals = {};
    state.items.forEach((item) => {
      totals[item.track] = (totals[item.track] || 0) + 1;
    });
    const groups = defs().map((def, index) => {
      const rect = fieldRect(index);
      const width = fieldCardWidth(rect);
      return {
        def, index, rect, side: rect.side,
        cardW: width,
        cardX: fieldCardLeft(rect, width),
        total: totals[def.key] || 0,
        items: [],
      };
    });
    const query = state.query.trim().toLowerCase();
    const visible = state.items.filter((item) => {
      if (!query) return true;
      return `${item.industry} ${item.verdict} ${item.track} ${item.scope_note}`
        .toLowerCase().includes(query);
    });
    visible.forEach((item) => {
      const group = groups.find((entry) => entry.def.key === item.track);
      (group || groups[groups.length - 1]).items.push(item);
    });

    const nodes = [];
    const more = [];
    groups.forEach((group) => {
      let shown = group.items.slice(0, PER_SLOT);
      // 从左侧历史「在地图中定位」过来时，把目标职业挤进可见的两个位置里
      if (state.forceRun && !shown.some((item) => item.run_id === state.forceRun)) {
        const forced = group.items.find((item) => item.run_id === state.forceRun);
        if (forced) shown = [forced, ...shown.slice(0, PER_SLOT - 1)];
      }
      shown.forEach((item, row) => {
        nodes.push({
          item,
          group: group.def.key,
          index: group.index,
          x: group.cardX + group.cardW / 2,
          y: group.rect.y + 76 + row * CARD_GAP,
          w: group.cardW,
          h: CARD_H,
          tilt: ((group.index + row) % 2 ? 0.55 : -0.55),
        });
      });
      if (group.items.length > shown.length) {
        more.push({
          group: group.def.key,
          count: group.items.length - shown.length,
          x: group.cardX + group.cardW / 2,
          y: group.rect.y + 162,
          w: group.cardW,
        });
      }
    });
    return { groups, nodes, more, visible };
  }

  /* ---------------- SVG：河、两岸、桥、船、小装饰 ---------------- */

  function artDefs() {
    return `<defs>` +
      '<linearGradient id="landWash" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#D8F7CD"/><stop offset=".48" stop-color="#A6E18E"/>' +
      '<stop offset="1" stop-color="#72C163"/></linearGradient>' +
      '<radialGradient id="topGlow" cx="50%" cy="4%" r="65%">' +
      '<stop offset="0" stop-color="#FFF8C9" stop-opacity=".82"/>' +
      '<stop offset="1" stop-color="#FFF8C9" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="riverBed" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#D8F2E7"/><stop offset=".5" stop-color="#B9E4D9"/>' +
      '<stop offset="1" stop-color="#8FCFC7"/></linearGradient>' +
      '<linearGradient id="riverFill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#A9ECFF" stop-opacity=".8"/>' +
      '<stop offset=".22" stop-color="#55C9F6" stop-opacity=".8"/>' +
      '<stop offset=".58" stop-color="#1F9FE2" stop-opacity=".88"/>' +
      '<stop offset="1" stop-color="#0B6BB5" stop-opacity=".92"/></linearGradient>' +
      '<linearGradient id="riverSheen" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#FFFFFF" stop-opacity=".56"/>' +
      '<stop offset=".45" stop-color="#D9F7FF" stop-opacity=".2"/>' +
      '<stop offset="1" stop-color="#FFFFFF" stop-opacity=".04"/></linearGradient>' +
      '<linearGradient id="riverDepth" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#08466F" stop-opacity=".03"/>' +
      '<stop offset=".5" stop-color="#063E66" stop-opacity=".16"/>' +
      '<stop offset="1" stop-color="#042E51" stop-opacity=".32"/></linearGradient>' +
      '<linearGradient id="bankGrass" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#C4F5A6"/><stop offset=".5" stop-color="#7ED26B"/>' +
      '<stop offset="1" stop-color="#45A84A"/></linearGradient>' +
      '<linearGradient id="bankMud" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#B78A55"/><stop offset=".55" stop-color="#95683C"/>' +
      '<stop offset="1" stop-color="#6E4B2E"/></linearGradient>' +
      '<linearGradient id="fieldLight" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#FFFFFF" stop-opacity=".34"/>' +
      '<stop offset=".55" stop-color="#FFFFFF" stop-opacity=".04"/>' +
      '<stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="fieldShade" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#103E1C" stop-opacity="0"/>' +
      '<stop offset="1" stop-color="#103E1C" stop-opacity=".22"/></linearGradient>' +
      '<linearGradient id="bankWet" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0" stop-color="#4B3520" stop-opacity=".3"/>' +
      '<stop offset="1" stop-color="#4B3520" stop-opacity="0"/></linearGradient>' +
      '<radialGradient id="treeLeaf" cx="35%" cy="24%" r="82%">' +
      '<stop offset="0" stop-color="#C5F68E"/><stop offset=".45" stop-color="#65C857"/>' +
      '<stop offset="1" stop-color="#1F7035"/></radialGradient>' +
      '<radialGradient id="bushLeaf" cx="35%" cy="25%" r="80%">' +
      '<stop offset="0" stop-color="#A9E779"/><stop offset=".55" stop-color="#55B451"/>' +
      '<stop offset="1" stop-color="#25723A"/></radialGradient>' +
      '<linearGradient id="boatWood" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#F3B56B"/><stop offset=".55" stop-color="#D4873F"/>' +
      '<stop offset="1" stop-color="#8F4A21"/></linearGradient>' +
      '<filter id="softBlur" x="-20%" y="-20%" width="140%" height="140%">' +
      '<feGaussianBlur stdDeviation="6"/></filter>' +
      '<pattern id="mapDots" width="24" height="24" patternUnits="userSpaceOnUse">' +
      '<circle cx="2" cy="2" r="1" fill="#2E7D3A" opacity=".24"/>' +
      '<circle cx="14" cy="13" r=".8" fill="#FFFFFF" opacity=".26"/></pattern>' +
      '<pattern id="grassBlades" width="28" height="28" patternUnits="userSpaceOnUse">' +
      '<path d="M5 21 Q4 14 2 10 M9 22 Q10 15 12 11 M18 23 Q17 16 15 12 M23 21 Q24 15 26 11" ' +
      'fill="none" stroke="#2F7D3C" stroke-width="1.2" opacity=".2"/>' +
      '<circle cx="7" cy="6" r="1" fill="#F3FFCE" opacity=".28"/>' +
      '<circle cx="20" cy="8" r=".8" fill="#2E7D3A" opacity=".18"/>' +
      '</pattern>' +
      '<pattern id="sandSpeck" width="18" height="18" patternUnits="userSpaceOnUse">' +
      '<circle cx="3" cy="4" r="1.2" fill="#3E7B3B" opacity=".22"/>' +
      '<circle cx="12" cy="2" r=".8" fill="#FFFAD2" opacity=".35"/>' +
      '<circle cx="9" cy="13" r=".9" fill="#2D6A36" opacity=".18"/>' +
      '<circle cx="16" cy="11" r="1.4" fill="#FFFFFF" opacity=".24"/></pattern>' +
      '<pattern id="riverbedGrain" width="34" height="34" patternUnits="userSpaceOnUse">' +
      '<circle cx="4" cy="6" r="1.5" fill="#5E9088" opacity=".28"/>' +
      '<ellipse cx="19" cy="4" rx="3.2" ry="1.7" fill="#F1FFF8" opacity=".28"/>' +
      '<circle cx="27" cy="14" r="1" fill="#5E9088" opacity=".22"/>' +
      '<ellipse cx="10" cy="22" rx="2.4" ry="1.3" fill="#5E9088" opacity=".26"/>' +
      '<circle cx="24" cy="29" r="1.7" fill="#F1FFF8" opacity=".22"/>' +
      '<circle cx="3" cy="30" r="1" fill="#5E9088" opacity=".18"/></pattern>' +
      '<pattern id="mudTexture" width="26" height="26" patternUnits="userSpaceOnUse">' +
      '<path d="M3 5 Q8 3 12 6 M16 4 Q20 2 24 6 M5 17 Q10 14 14 18 M18 20 Q22 17 25 21 M2 24 Q5 21 9 23" ' +
      'fill="none" stroke="#4E351E" stroke-width=".9" opacity=".32" stroke-linecap="round"/>' +
      '<circle cx="7" cy="11" r="1.1" fill="#4E351E" opacity=".26"/>' +
      '<circle cx="20" cy="12" r=".9" fill="#FFF3DA" opacity=".25"/>' +
      '<circle cx="12" cy="24" r="1.3" fill="#3F2A16" opacity=".2"/></pattern>' +
      '<linearGradient id="bottomMist" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#E4F8DA" stop-opacity="0"/>' +
      '<stop offset="1" stop-color="#D8F4CF" stop-opacity=".8"/></linearGradient>' +
      '</defs>';
  }

  function backgroundSvg() {
    const contours = [-1, 1].map((side) => [20, 48, 80].map((offset) => (
      `<path class="map-contour" d="${smoothPath(riverSidePoints(side, offset))}"/>`
    )).join('')).join('');

    const birds = [[286, 66, 1], [324, 52, .85], [952, 58, -1], [988, 76, .8]]
      .map(([x, y, s], i) => (
        `<path class="map-bird" transform="translate(${x} ${y}) scale(${s} 1)" ` +
        `d="M0 0 q5 -6 10 0 q5 -6 10 0"${i > 1 ? ' opacity=".7"' : ''}/>`
      )).join('');

    const sign = '<g class="map-flow-sign" transform="translate(1112 72)">' +
      '<rect x="-48" y="-17" width="96" height="34" rx="17"/>' +
      '<path class="map-flow-arrow" d="M-30 -7 L-30 7 M-35 2 L-30 7 L-25 2"/>' +
      '<text x="-16" y="4">顺流而下</text>' +
      '</g>';

    return `<g class="map-land">` +
      `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#landWash)"/>` +
      `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#grassBlades)" opacity=".8"/>` +
      `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#mapDots)" opacity=".35"/>` +
      `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#topGlow)"/>` +
      contours + birds + sign +
      '</g>';
  }

  function waterSvg() {
    const river = riverPolygon();
    const sheen = riverInnerPolygon(0.56);
    const depth = riverInnerPolygon(0.8);

    // 河岸：窄沙带 + 水线暗影 + 湿沙纹理。先画岸带，再画水，水会自然压住内缘。
    const banks = [-1, 1].map((side) => {
      const strip = bankStripPolygon(side);
      const mudMarks = [];
      for (let i = 0; i < 18; i += 1) {
        const y = 105 + i * 52;
        const r = riverAt(y);
        const off = 2.5 + rand(i, side < 0 ? 201 : 202) * 5.5;
        const x = side < 0 ? r.left - off : r.right + off;
        const dx = 2.5 + rand(i, 203) * 4.5;
        const dy = 1.2 + rand(i, 204) * 2.6;
        mudMarks.push(
          `<path class="map-mud-crack" d="M ${fmt(x)} ${fmt(y)} l ${fmt(dx)} ${fmt(dy)} ` +
          `m ${fmt(-dx)} 0 l ${fmt(dx * 0.7)} ${fmt(-dy)}"/>` +
          `<ellipse class="map-mud-clod" cx="${fmt(x - dx * 0.4)}" cy="${fmt(y + 5)}" ` +
          `rx="${fmt(1.4 + rand(i, 205) * 2.2)}" ry="${fmt(.8 + rand(i, 206) * 1.2)}"/>`,
        );
      }
      return `<path class="map-bank-shadow" d="${smoothPath(riverSidePoints(side, BANK_WIDTH))}"/>` +
        `<path class="map-bank-grass" d="${strip}" fill="url(#bankGrass)"/>` +
        `<path class="map-bank-speck" d="${strip}" fill="url(#sandSpeck)"/>` +
        `<path class="map-bank-ripple" d="${smoothPath(riverSidePoints(side, BANK_WIDTH * 0.58))}"/>` +
        `<path class="map-bank-grass-edge" d="${smoothPath(riverSidePoints(side, BANK_WIDTH - 1))}"/>` +
        `<path class="map-bank-mud" d="${bankStripPolygon(side, 11)}" fill="url(#bankMud)"/>` +
        `<path class="map-bank-mud-texture" d="${bankStripPolygon(side, 11)}" fill="url(#mudTexture)"/>` +
        mudMarks.join('') +
        `<path class="map-bank-wet" d="${smoothPath(riverSidePoints(side, 3))}"/>`;
    }).join('');

    const edges = [-1, 1].map((side) => (
      `<path class="map-river-edge" d="${smoothPath(riverSidePoints(side))}"/>`
    )).join('');
    const shade = [-1, 1].map((side) => (
      `<path class="map-river-shade" d="${smoothPath(riverSidePoints(side, -9))}"/>`
    )).join('');
    const foam = [-1, 1].map((side) => (
      `<path class="map-river-foam" d="${smoothPath(riverSidePoints(side, -11))}"/>`
    )).join('');
    // 河床：先铺浅色河床与细砂，再放一层被水遮住的石头和卵石。
    const bedPebbles = [];
    for (let i = 0; i < 42; i += 1) {
      const y = 74 + rand(i, 101) * 970;
      const r = riverAt(y);
      const x = r.x + (rand(i, 102) - 0.5) * r.half * 1.55;
      const rx = 1.2 + rand(i, 103) * 4.8;
      const ry = rx * (0.35 + rand(i, 104) * 0.35);
      bedPebbles.push(
        `<ellipse class="map-bed-pebble" cx="${fmt(x)}" cy="${fmt(y)}" ` +
        `rx="${fmt(rx)}" ry="${fmt(ry)}"/>`,
      );
    }
    const bedStones = [];
    for (let i = 0; i < 16; i += 1) {
      const y = 130 + i * 58;
      const r = riverAt(y);
      const x = r.x + (rand(i, 111) - 0.5) * r.half * 1.2;
      const rx = 5 + rand(i, 112) * 11;
      const ry = rx * (0.42 + rand(i, 113) * 0.25);
      bedStones.push(
        `<g class="map-bed-stone-group">` +
        `<ellipse class="map-bed-stone-shadow" cx="${fmt(x + 2)}" cy="${fmt(y + 3)}" ` +
        `rx="${fmt(rx + 2)}" ry="${fmt(ry + 1.5)}"/>` +
        `<ellipse class="map-bed-stone" cx="${fmt(x)}" cy="${fmt(y)}" ` +
        `rx="${fmt(rx)}" ry="${fmt(ry)}"/>` +
        `<ellipse class="map-bed-stone-light" cx="${fmt(x - rx * 0.22)}" cy="${fmt(y - ry * 0.25)}" ` +
        `rx="${fmt(rx * 0.4)}" ry="${fmt(ry * 0.35)}"/>` +
        '</g>',
      );
    }

    const current = riverCenterPath();

    // 多条顺流线：短虚线、不同偏移和速度，让河面有持续流动感。
    const flowLines = [-0.62, -0.3, 0.08, 0.42, 0.68].map((fraction, index) => (
      `<path class="map-current map-current-${index + 1}" d="${riverFlowPath(fraction)}"/>`
    )).join('');

    const ripples = [];
    for (let i = 0; i < 46; i += 1) {
      const y = 64 + i * 22.5;
      const r = riverAt(y);
      const x = r.x + (rand(i, 1) - 0.5) * r.half * 1.16;
      const len = 7 + rand(i, 2) * 28;
      const cls = i % 4 === 0 ? 'map-ripple map-ripple-soft' : 'map-ripple';
      ripples.push(
        `<path class="${cls}" style="animation-delay:${fmt(-rand(i, 3) * 5)}s" ` +
        `d="M ${fmt(x - len / 2)} ${fmt(y)} ` +
        `q ${fmt(len / 4)} -3 ${fmt(len / 2)} 0 q ${fmt(len / 4)} 3 ${fmt(len / 2)} 0"/>`,
      );
    }

    const glints = [];
    for (let i = 0; i < 22; i += 1) {
      const y = 90 + rand(i, 7) * 940;
      const r = riverAt(y);
      const x = r.x + (rand(i, 8) - 0.5) * r.half * 1.1;
      glints.push(
        `<ellipse class="map-glint" style="animation-delay:${fmt(-rand(i, 9) * 4)}s" ` +
        `cx="${fmt(x)}" cy="${fmt(y)}" rx="${fmt(1.4 + rand(i, 10) * 3.2)}" ry="${fmt(.7 + rand(i, 11) * 1.2)}"/>`,
      );
    }

    const stones = [[320, 1], [610, -1], [840, 1], [1010, -1], [430, -1], [180, 1], [745, -1]]
      .map(([y, side], i) => {
        const r = riverAt(y);
        const x = r.x + side * r.half * (0.45 + (i % 4) * 0.06);
        const rx = 9 + (i % 3);
        const ry = 4 + (i % 2) * 0.4;
        return `<g class="map-stone-group">` +
          `<ellipse class="map-stone-ripple" cx="${fmt(x)}" cy="${fmt(y + 3)}" ` +
          `rx="${fmt(rx + 8)}" ry="${fmt(ry + 4)}"/>` +
          `<ellipse class="map-stone-shadow" cx="${fmt(x + 2)}" cy="${fmt(y + 4)}" ` +
          `rx="${(10 + (i % 3)).toFixed(1)}" ry="${(4 + (i % 2) * 0.7).toFixed(1)}"/>` +
          `<ellipse class="map-stone" cx="${fmt(x)}" cy="${fmt(y)}" ` +
          `rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}"/>` +
          '</g>';
      }).join('');

    // 天空反光与岸影：用柔和模糊的形状压进水面，避免只靠一条平涂渐变。
    const cloudReflections = [];
    for (let i = 0; i < 7; i += 1) {
      const y = 140 + i * 132;
      const r = riverAt(y);
      const x = r.x + (rand(i, 51) - 0.5) * r.half * 0.9;
      cloudReflections.push(
        `<ellipse class="map-cloud-reflection" cx="${fmt(x)}" cy="${fmt(y)}" ` +
        `rx="${fmt(20 + rand(i, 52) * 28)}" ry="${fmt(5 + rand(i, 53) * 7)}"/>`,
      );
    }
    const bankReflections = [-1, 1].map((side) => [230, 470, 700, 920].map((y) => {
      const r = riverAt(y);
      const x = side < 0 ? r.left + 18 : r.right - 18;
      return `<ellipse class="map-bank-reflection" cx="${fmt(x)}" cy="${y}" ` +
        `rx="17" ry="42"/>`;
    }).join('')).join('');

    const lilies = [[250, -1, -7], [760, 1, 8], [980, -1, -5], [560, 1, 4], [360, 1, 12]]
      .map(([y, side, rotate]) => {
        const r = riverAt(y);
        const x = side < 0 ? r.left + 25 : r.right - 25;
        return `<g class="map-lily" transform="translate(${fmt(x)} ${y}) rotate(${rotate})">` +
          '<ellipse rx="13" ry="6"/><path d="M0 -2 L0 2"/>' +
          '<circle class="map-lily-flower" cx="-4" cy="-4" r="2.6"/></g>';
      }).join('');

    const leaves = [[350, -1, 14], [710, 1, -22], [990, 1, 28], [520, -1, -9], [880, -1, -16]]
      .map(([y, side, rotate]) => {
        const r = riverAt(y);
        const x = r.x + side * r.half * 0.62;
        return `<g class="map-leaf" transform="translate(${fmt(x)} ${y}) rotate(${rotate})">` +
          '<path d="M0 0 Q6 -5 12 0 Q6 5 0 0 Z"/><path class="map-leaf-rib" d="M1 0 L10 0"/></g>';
      }).join('');

    return `<g class="map-water">` +
      `<g class="map-banks">${banks}</g>` +
      `<path class="map-riverbed" d="${river}" fill="url(#riverBed)"/>` +
      `<path class="map-riverbed-grain" d="${river}" fill="url(#riverbedGrain)"/>` +
      `<g class="map-bed-stones">${bedPebbles.join('')}${bedStones.join('')}</g>` +
      `<path class="map-river" d="${river}" fill="url(#riverFill)"/>` +
      `<path class="map-river-depth" d="${depth}" fill="url(#riverDepth)"/>` +
      `<path class="map-river-sheen" d="${sheen}" fill="url(#riverSheen)"/>` +
      shade + edges + foam +
      `<g class="map-reflections" filter="url(#softBlur)">` +
      cloudReflections.join('') + bankReflections + '</g>' +
      flowLines +
      ripples.join('') + glints.join('') + stones + lilies + leaves +
      '</g>';
  }

  function fieldSvg(group) {
    const rect = group.rect;
    const empty = group.total === 0;
    const active = state.activeTrack === group.def.key;
    const dim = Boolean(state.activeTrack) && !active;
    const classes = ['map-field'];
    if (empty) classes.push('is-empty');
    if (active) classes.push('is-active');
    if (dim) classes.push('is-dim');
    const shape = fieldShape(rect);
    return `<g class="${classes.join(' ')}" data-field="${esc(group.def.key)}">` +
      `<path class="map-field-shadow" d="${shape}" transform="translate(7 9)"/>` +
      `<path class="map-field-body" d="${shape}" fill="${rect.tone}"/>` +
      `<path class="map-field-light" d="${shape}" fill="url(#fieldLight)"/>` +
      `<path class="map-field-shade" d="${shape}" fill="url(#fieldShade)"/>` +
      `<path class="map-field-texture" d="${shape}" fill="url(#grassBlades)" opacity=".65"/>` +
      `<path class="map-field-dots" d="${shape}" fill="url(#mapDots)" opacity=".44"/>` +
      (empty ? `<text class="map-field-fog" x="${fmt(rect.x + rect.w / 2)}" ` +
        `y="${fmt(rect.y + 110)}" text-anchor="middle">尚未探索</text>` : '') +
      '</g>';
  }

  function pierSvg(group) {
    const rect = group.rect;
    const y = rect.y + 150;
    const edge = riverAt(y);
    const dir = rect.side === 'left' ? 1 : -1;
    const x1 = rect.side === 'left' ? edge.left - 4 : edge.right + 4;
    const x2 = x1 + dir * 52;
    const active = state.activeTrack === group.def.key;
    const dim = Boolean(state.activeTrack) && !active;
    const classes = ['map-pier'];
    if (active) classes.push('is-active');
    if (dim) classes.push('is-dim');
    const slats = [0.28, 0.52, 0.76].map((k) => {
      const x = x1 + (x2 - x1) * k;
      return `<path class="map-pier-slat" d="M ${fmt(x)} ${fmt(y - 5)} L ${fmt(x)} ${fmt(y + 5)}"/>`;
    }).join('');
    return `<g class="${classes.join(' ')}" data-pier="${esc(group.def.key)}">` +
      `<path class="map-pier-shadow" d="M ${fmt(x1)} ${fmt(y + 4)} L ${fmt(x2)} ${fmt(y + 4)}"/>` +
      `<path class="map-pier-plank" d="M ${fmt(x1)} ${fmt(y)} L ${fmt(x2)} ${fmt(y)}"/>` +
      slats +
      `<circle class="map-pier-post" cx="${fmt(x2)}" cy="${fmt(y - 4)}" r="3.2"/>` +
      `<circle class="map-pier-post" cx="${fmt(x2)}" cy="${fmt(y + 4)}" r="3.2"/>` +
      '</g>';
  }

  function bridgeSvg(step) {
    const y = step.y;
    const edge = riverAt(y);
    // 桥只落在河岸上，不延伸到两侧的职业色块里；阶段与职业区块是两条独立线索。
    const x1 = edge.left - 22;
    const x2 = edge.right + 22;
    const cx = (x1 + x2) / 2;
    const deckY = y + 8;
    const deckCtrl = y - 32;
    const railY = y - 8;
    const railCtrl = y - 50;
    const deck = `M ${fmt(x1)} ${fmt(deckY)} Q ${fmt(cx)} ${fmt(deckCtrl)} ${fmt(x2)} ${fmt(deckY)}`;
    const rail = `M ${fmt(x1)} ${fmt(railY)} Q ${fmt(cx)} ${fmt(railCtrl)} ${fmt(x2)} ${fmt(railY)}`;
    const posts = [0.12, 0.3, 0.5, 0.7, 0.88].map((k) => {
      const [rx, ry] = quadPoint(x1, railY, cx, railCtrl, x2, railY, k);
      const [dx, dy] = quadPoint(x1, deckY, cx, deckCtrl, x2, deckY, k);
      return `<path class="map-bridge-post" d="M ${fmt(rx)} ${fmt(ry)} L ${fmt(dx)} ${fmt(dy)}"/>`;
    }).join('');
    const slats = [];
    for (let k = 0.06; k <= 0.95; k += 0.08) {
      const [dx, dy] = quadPoint(x1, deckY, cx, deckCtrl, x2, deckY, k);
      slats.push(`<path class="map-bridge-slat" d="M ${fmt(dx)} ${fmt(dy - 4)} L ${fmt(dx)} ${fmt(dy + 4)}"/>`);
    }
    const classes = ['map-bridge', `is-${step.status}`];
    if (state.activeGrowth === step.id) classes.push('is-active');
    return `<g class="${classes.join(' ')}" data-growth="${esc(step.id)}">` +
      `<path class="map-bridge-shadow" d="${deck}" transform="translate(0 9)"/>` +
      `<path class="map-bridge-deck" d="${deck}"/>` +
      `<path class="map-bridge-rail" d="${rail}"/>` +
      posts + slats.join('') +
      '</g>';
  }

  function treeSvg(x, y, scale = 1) {
    return `<g class="map-tree" transform="translate(${fmt(x)} ${fmt(y)}) scale(${scale})">` +
      '<ellipse class="map-tree-shadow" cx="10" cy="5" rx="31" ry="11"/>' +
      '<path class="map-tree-trunk" d="M-3 0 L-2 -23 Q0 -29 2 -23 L3 0 Z"/>' +
      '<circle class="map-tree-canopy" cx="-14" cy="-21" r="15"/>' +
      '<circle class="map-tree-canopy" cx="15" cy="-23" r="16"/>' +
      '<circle class="map-tree-canopy" cx="0" cy="-35" r="18"/>' +
      '<circle class="map-tree-highlight" cx="-6" cy="-40" r="9"/>' +
      '<circle class="map-tree-highlight" cx="15" cy="-30" r="6"/>' +
      '<circle class="map-tree-highlight" cx="-17" cy="-27" r="5"/>' +
      '</g>';
  }

  function bushSvg(x, y, scale = 1) {
    return `<g class="map-bush" transform="translate(${fmt(x)} ${fmt(y)}) scale(${scale})">` +
      '<ellipse class="map-bush-shadow" cx="5" cy="4" rx="18" ry="7"/>' +
      '<ellipse cx="0" cy="-5" rx="12" ry="8"/>' +
      '<ellipse cx="-11" cy="0" rx="9" ry="6"/>' +
      '<ellipse cx="11" cy="0" rx="10" ry="6"/>' +
      '<ellipse class="map-bush-highlight" cx="-3" cy="-8" rx="6" ry="4"/>' +
      '</g>';
  }

  function reedSvg(x, y, flip = 1, scale = 1) {
    return `<g class="map-reed" transform="translate(${fmt(x)} ${fmt(y)}) scale(${fmt(flip * scale)} ${fmt(scale)})">` +
      '<path d="M0 0 Q-2 -12 -7 -20"/>' +
      '<path d="M3 0 Q2 -14 0 -24"/>' +
      '<path d="M6 0 Q8 -11 13 -18"/>' +
      '<path d="M-2 0 Q-5 -8 -10 -11"/>' +
      '<ellipse class="map-reed-head" cx="-7" cy="-22" rx="1.7" ry="4"/>' +
      '<ellipse class="map-reed-head" cx="0" cy="-26" rx="1.8" ry="4.6"/>' +
      '<ellipse class="map-reed-head" cx="13" cy="-19" rx="1.5" ry="3.6"/>' +
      '</g>';
  }

  function grassSvg(x, y, scale = 1) {
    return `<g class="map-grass" transform="translate(${fmt(x)} ${fmt(y)}) scale(${fmt(scale)})">` +
      '<path d="M0 0 L-4 -10 M0 0 L0 -13 M0 0 L5 -9 M0 0 L8 -7"/>' +
      '</g>';
  }

  function flowerSvg(x, y, tone = '#E8B7A6') {
    return `<g class="map-flower" transform="translate(${fmt(x)} ${fmt(y)})">` +
      '<path d="M0 0 Q1 -8 0 -13"/>' +
      `<circle cx="0" cy="-14" r="2.2" fill="${tone}"/>` +
      '<circle cx="0" cy="-14" r="1" fill="#F4D47F"/>' +
      '</g>';
  }

  function bankStoneSvg(x, y, scale = 1) {
    return `<g class="map-bank-stone" transform="translate(${fmt(x)} ${fmt(y)}) scale(${fmt(scale)})">` +
      '<ellipse cx="2" cy="3" rx="9" ry="4.2" fill="rgba(79,73,55,.13)"/>' +
      '<path d="M-8 1 Q-6 -5 1 -5 Q8 -4 9 1 Q8 5 1 5 Q-6 5 -8 1 Z"/>' +
      '</g>';
  }

  function bankSvg() {
    const trees = [[200, 118, 1], [1000, 116, .9], [176, 1074, 1.05], [1024, 1072, .95]]
      .map(([x, y, s]) => treeSvg(x, y, s)).join('');
    // 河岸两侧再补一排小树，树冠压在草岸/地块边缘，增加两岸的纵深。
    const bankTrees = [[250, -1, .8], [470, 1, .74], [710, -1, .82],
                       [930, 1, .76], [360, 1, .7], [620, -1, .72], [1040, -1, .76],
                       [540, -1, .66], [840, 1, .7]]
      .map(([y, side, s]) => {
        const r = riverAt(y);
        return treeSvg(side < 0 ? r.left - 27 : r.right + 27, y, s);
      }).join('');
    const bushes = [[300, 380, .9], [900, 380, .8], [330, 610, .85],
                    [870, 610, .9], [300, 840, .8], [900, 840, .85]]
      .map(([x, y, s]) => bushSvg(x, y, s)).join('');

    // 芦苇沿河岸成簇分布；用确定性随机做高低、疏密变化。
    const reedGroups = [];
    for (let i = 0; i < 18; i += 1) {
      const y = 108 + i * 55;
      const side = i % 2 === 0 ? -1 : 1;
      const r = riverAt(y);
      const edge = side < 0 ? r.left + 12 : r.right - 12;
      const scale = .8 + rand(i, 21) * .55;
      reedGroups.push(reedSvg(edge, y, side < 0 ? 1 : -1, scale));
      if (i % 3 === 0) {
        reedGroups.push(reedSvg(
          edge + (side < 0 ? -9 : 9), y + 6, side < 0 ? 1 : -1, scale * .72,
        ));
      }
    }
    const reeds = reedGroups.join('');

    const grass = [];
    const flowerColors = ['#FF8FA3', '#FFD447', '#B58CFF', '#FF9F5A'];
    for (let i = 0; i < 28; i += 1) {
      const y = 122 + (i * 37) % 940;
      const side = i % 2 === 0 ? -1 : 1;
      const r = riverAt(y);
      const x = side < 0 ? r.left - (18 + rand(i, 31) * 26) : r.right + 18 + rand(i, 31) * 26;
      grass.push(grassSvg(x, y, .7 + rand(i, 32) * .55));
      if (i % 4 === 1) {
        grass.push(flowerSvg(x + 8, y + 2, flowerColors[i % flowerColors.length]));
      }
    }
    const grassSvgMarkup = grass.join('');

    const bankStones = [];
    for (let i = 0; i < 20; i += 1) {
      const y = 150 + i * 46;
      const side = i % 2 === 0 ? -1 : 1;
      const r = riverAt(y);
      const x = side < 0 ? r.left - 5 - rand(i, 41) * 10 : r.right + 5 + rand(i, 41) * 10;
      bankStones.push(bankStoneSvg(x, y, .65 + rand(i, 42) * .55));
    }
    return trees + bankTrees + bushes + reeds + grassSvgMarkup + bankStones.join('');
  }

  function personBody() {
    return '<g class="map-person">' +
      '<path d="M-13 58 L-15 84" stroke="#1E5B56" stroke-width="9" stroke-linecap="round"/>' +
      '<path d="M13 58 L16 84" stroke="#1E5B56" stroke-width="9" stroke-linecap="round"/>' +
      '<ellipse cx="-18" cy="88" rx="11" ry="6" fill="#17413D"/>' +
      '<ellipse cx="19" cy="88" rx="11" ry="6" fill="#17413D"/>' +
      '<path d="M-30 16 Q-41 20 -38 42 L-26 48 Z" fill="#D65A3B" stroke="#3E4A42" stroke-width="2" stroke-linejoin="round"/>' +
      '<path d="M-22 14 Q-24 4 -12 2 L12 2 Q24 4 22 14 L20 58 Q0 66 -20 58 Z" fill="#FFE078" stroke="#3E4A42" stroke-width="2.2" stroke-linejoin="round"/>' +
      '<path d="M0 5 L0 61" stroke="#E8B84A" stroke-width="1.5"/>' +
      '<circle cx="0" cy="22" r="2.1" fill="#C95032"/><circle cx="0" cy="38" r="2.1" fill="#C95032"/>' +
      '<path d="M-22 20 Q-36 28 -33 46" fill="none" stroke="#FFE078" stroke-width="9" stroke-linecap="round"/>' +
      '<circle cx="-33" cy="47" r="5" fill="#F2CDA9" stroke="#3E4A42" stroke-width="1.5"/>' +
      '<g class="map-person-wave">' +
      '<path d="M22 18 Q38 8 42 -8" fill="none" stroke="#FFE078" stroke-width="9" stroke-linecap="round"/>' +
      '<circle cx="43" cy="-10" r="5.2" fill="#F2CDA9" stroke="#3E4A42" stroke-width="1.5"/>' +
      '</g>' +
      '<circle cx="0" cy="-18" r="21" fill="#F6D3AE" stroke="#3E4A42" stroke-width="2.2"/>' +
      '<path d="M-21 -20 Q-20 -42 0 -40 Q21 -40 21 -19 Q15 -31 4 -30 Q-8 -29 -14 -19 Z" fill="#3A3028"/>' +
      '<path d="M-24 -32 Q0 -50 24 -32 Z" fill="#FFBF45" stroke="#3E4A42" stroke-width="2" stroke-linejoin="round"/>' +
      '<path d="M-29 -32 Q0 -39 29 -32" fill="none" stroke="#3E4A42" stroke-width="3" stroke-linecap="round"/>' +
      '<circle cx="-7" cy="-16" r="2" fill="#3E4A42"/><circle cx="7" cy="-16" r="2" fill="#3E4A42"/>' +
      '<path d="M-6 -8 Q0 -2 6 -8" fill="none" stroke="#B4674F" stroke-width="2" stroke-linecap="round"/>' +
      '<circle cx="-13" cy="-9" r="3" fill="#EBA99A" opacity=".55"/>' +
      '<circle cx="13" cy="-9" r="3" fill="#EBA99A" opacity=".55"/>' +
      '</g>';
  }

  function boatSvg() {
    const r = riverAt(100);
    return `<g class="map-boat-wrap" transform="translate(${fmt(r.x)} 95)">` +
      '<ellipse class="map-boat-reflection" cx="0" cy="46" rx="74" ry="11"/>' +
      '<ellipse class="map-boat-shadow" cx="0" cy="32" rx="68" ry="9"/>' +
      '<path class="map-boat-wake" d="M-78 30 Q-106 38 -134 30"/>' +
      '<path class="map-boat-wake" d="M72 28 Q98 36 124 28"/>' +
      '<g class="map-boat">' +
      '<path class="map-boat-hull" d="M-64 0 Q0 32 64 0 L52 20 Q0 46 -52 20 Z"/>' +
      '<path class="map-boat-rim" d="M-58 5 Q0 32 58 5"/>' +
      '<path class="map-boat-seat" d="M-34 12 L34 12"/>' +
      `<g transform="translate(0 -34) scale(.52)">${personBody()}</g>` +
      '<path class="map-boat-pole" d="M-48 -76 L-48 0"/>' +
      '<path class="map-boat-flag" d="M-48 -72 L-14 -61 L-48 -50 Z"/>' +
      '<circle class="map-lantern-glow" cx="46" cy="-4" r="17"/>' +
      '<circle class="map-lantern" cx="46" cy="-4" r="7"/>' +
      '<circle class="map-lantern-core" cx="46" cy="-4" r="3"/>' +
      '</g></g>';
  }

  function renderArt(L) {
    const art = $('#mapArt');
    if (!art) return;
    art.innerHTML = artDefs() +
      backgroundSvg() +
      `<g class="map-fields">${L.groups.map(fieldSvg).join('')}</g>` +
      waterSvg() +
      `<g class="map-bank-deco">${bankSvg()}</g>` +
      `<g class="map-bridges">${growthPlan(state.profile).steps.map(bridgeSvg).join('')}</g>` +
      `<g class="map-piers">${L.groups.map(pierSvg).join('')}</g>` +
      boatSvg() +
      `<rect class="map-bottom-mist" x="0" y="${H - 76}" width="${W}" height="76" fill="url(#bottomMist)"/>`;
  }

  /* ---------------- DOM 层：河岸名牌、纸签、小船 ---------------- */

  function growthStatusText(status) {
    return { done: '已完成', current: '正在走', next: '下一站', future: '计划中' }[status] || '计划中';
  }

  function renderGrowth() {
    const box = $('#mapGrowth');
    if (!box) return;
    const growth = growthPlan(state.profile);
    box.innerHTML = growth.steps.map((step) => {
      const r = riverAt(step.y);
      const active = state.activeGrowth === step.id;
      // 第一座桥离船太近，标签放到左岸空地上，避免压住船和「现在的我」。
      const isFirst = step.id === 'research';
      const labelX = isFirst ? r.left - 100 : r.x;
      const labelY = isFirst ? step.y - 30 : step.y - 34;
      return `<button type="button" class="map-growth-pill is-${step.status}${active ? ' is-active' : ''}" ` +
        `data-growth="${esc(step.id)}" style="--x:${fmt(labelX)}px;--y:${labelY}px" ` +
        `title="${esc(step.label + ' · ' + growthStatusText(step.status))}">` +
        `<span class="map-growth-no">0${step.index + 1}</span>` +
        `<span class="map-growth-name">${esc(step.label)}</span>` +
        `<span class="map-growth-state">${growthStatusText(step.status)}</span>` +
        '</button>';
    }).join('');
  }

  function renderDom(L) {
    const box = $('#mapNodes');
    if (!box) return;
    const labels = L.groups.map((group) => {
      const rect = group.rect;
      const active = state.activeTrack === group.def.key;
      const dim = Boolean(state.activeTrack) && !active;
      const right = group.side === 'right';
      return `<button type="button" class="map-bank-label${right ? ' is-right' : ''}` +
        `${active ? ' is-active' : ''}${dim ? ' is-dim' : ''}" ` +
        `data-group="${esc(group.def.key)}" title="${esc(group.def.units)}" ` +
        `style="--x:${group.cardX}px;--y:${rect.y + 8}px;--w:${group.cardW}px;--tone:${rect.ink}">` +
        '<span class="map-bank-head">' +
        '<i class="map-bank-station"></i>' +
        `<span class="map-bank-name">${esc(group.def.key)}</span>` +
        '</span>' +
        `<span class="map-bank-en">${esc(TRACK_EN[group.def.key] || '')}` +
        `<span class="map-bank-count">· ${group.total ? group.total + ' 个职业' : '未探索'}</span>` +
        '</span>' +
        '</button>';
    }).join('');

    const nodes = L.nodes.map((node) => {
      const item = node.item;
      const active = item.run_id === state.activeRun;
      const dim = Boolean(state.activeTrack) && state.activeTrack !== node.group;
      return `<button type="button" class="map-node${active ? ' is-active' : ''}${dim ? ' is-dim' : ''}" ` +
        `data-run="${esc(item.run_id)}" ` +
        `style="--x:${node.x}px;--y:${node.y}px;--w:${node.w}px;--h:${node.h}px;--tilt:${node.tilt}deg" ` +
        `title="${esc(item.industry + '：' + item.verdict)}">` +
        '<span class="map-node-pin"><i></i></span>' +
        `<span class="map-node-text"><strong>${esc(item.industry)}${item.starred ? '<em class="map-node-star">★</em>' : ''}</strong>` +
        `<small>${esc(clip(item.verdict, 22))}</small></span>` +
        `<span class="map-node-meta">${item.sources ? esc(item.sources + ' 源') : ''}</span>` +
        '</button>';
    }).join('');

    const more = L.more.map((entry) => (
      `<button type="button" class="map-more" data-group="${esc(entry.group)}" data-more="1" ` +
      `style="--x:${entry.x}px;--y:${entry.y}px;--w:${entry.w}px">` +
      `还有 ${entry.count} 个职业 · 看这一段 →</button>`
    )).join('');

    const boat = riverAt(100);
    box.innerHTML = labels + nodes + more +
      `<button type="button" class="map-center-badge" data-reset="1" ` +
      `style="--x:${fmt(boat.x)}px;--y:176px" title="回到整张地图">现在的我 · 起点</button>`;
    renderGrowth();
  }

  /* ---------------- 右侧面板 ---------------- */

  function shortDate(iso) {
    const text = String(iso || '');
    return text ? text.slice(0, 16) : '时间未知';
  }

  function confidenceLabel(value) {
    return { high: '较明确', medium: '有线索', low: '待核实' }[value] || '待核实';
  }

  function chipsHtml() {
    const all = defs();
    const total = state.items.length;
    const chips = all.map((entry) => (
      `<button type="button" class="mp-chip${state.activeTrack === entry.key ? ' is-active' : ''}" ` +
      `data-group="${esc(entry.key)}" title="${esc(entry.units)}">` +
      `${esc(entry.key)}<span>${entry.count || 0}</span></button>`
    )).join('');
    return `<div class="mp-chips">` +
      `<button type="button" class="mp-chip mp-chip-all${state.activeTrack ? '' : ' is-active'}" data-reset="1">全部<span>${total}</span></button>` +
      chips + '</div>';
  }

  function overviewHtml(L) {
    const total = state.items.length;
    const counts = {};
    L.groups.forEach((group) => { counts[group.def.key] = group.items.length; });
    const named = L.groups.filter((group) => group.def.key !== '待归类');
    const top = named.slice().sort((a, b) => b.items.length - a.items.length)[0];
    let insight;
    if (top && top.items.length && top.items.length / total >= 0.5) {
      insight = `你的 ${total} 份调研里有 ${top.items.length} 份落在「${top.def.key}」，其余方向的样本很少。` +
        '初步分析：目前的职业探索集中在一条赛道上，下一步更值得把这条赛道里门槛、日常与退出路径最接近的' +
        '两三个岗位横向比较，再决定要不要换方向，而不是继续在同一条赛道里堆报告。';
    } else if (named.some((group) => group.items.length)) {
      const hit = named.filter((group) => group.items.length).length;
      insight = `目前有 ${hit} 个行业方向留下了调研样本，分布相对分散。` +
        '初步分析：方向铺得广是好事，但下一步更值得比较同一方向内部的岗位差异，' +
        '看清哪条路的入口、日常与退出成本最接近你现在的约束。';
    } else {
      insight = '所有报告都还没能归到具体方向。可以先点开下面的报告速览，用下拉框手动归类；' +
        '或者补一次更聚焦的调研，让报告自己说清楚这是哪条行业赛道。';
    }
    const generic = counts['待归类'] || 0;
    if (generic) {
      insight += ` 另有 ${generic} 份报告没有清晰的方向线索，暂时归在「待归类」，可以在报告速览里手动改。`;
    }
    const emptyFields = L.groups.filter((group) => !group.items.length).length;
    const growth = growthPlan(state.profile);
    const position = Math.max(1, Math.min(growth.current + 1, growth.steps.length));
    const growthBlock = '<div class="mp-growth-summary">' +
      `<p class="mp-kicker">成长桥 · ${esc(growth.stage)}</p>` +
      `<h4>当前第 ${position} / ${growth.steps.length} 站${growth.estimated ? '（阶段未填，按默认推算）' : ''}</h4>` +
      growthListHtml(growth) +
      '<p class="mp-muted">按你画像里的当前阶段估算；点桥名看这一站要做什么。</p></div>';
    return `<section class="mp-card mp-overview">` +
      '<p class="mp-kicker">从这条河能看出什么</p>' +
      `<h3>你与 ${total} 个未来职业</h3>` +
      `<p class="mp-insight">${esc(insight)}</p>` +
      growthBlock +
      `<div class="mp-legend"><span><i class="lg-current"></i>虚线水流 = 你正在铺开的调研主线</span>` +
      '<span><i class="lg-solid"></i>亮起的纸签 = 当前正在看的这份报告</span>' +
      `<span><i class="lg-fog"></i>空白河岸 = 还没探索的方向（${emptyFields} 段）</span></div>` +
      '<p class="mp-muted">点岸上的纸签看报告速览；点方向名字只看这一段河岸；点船上的「现在的我」回到整张地图。</p>' +
      '</section>';
  }

  function trackHtml(L) {
    const group = L.groups.find((entry) => entry.def.key === state.activeTrack);
    if (!group) return overviewHtml(L);
    const def = group.def;
    const total = state.items.length || 1;
    const share = Math.round(group.items.length / total * 100);
    const rows = group.items.length ? group.items.map((item) => (
      `<button type="button" class="mp-row" data-run="${esc(item.run_id)}">` +
      `<span class="mp-row-name">${esc(item.industry)}${item.starred ? '<i class="mp-star">★</i>' : ''}</span>` +
      `<span class="mp-row-verdict">${esc(clip(item.verdict, 30))}</span></button>`
    )).join('') : '<p class="mp-muted">这个方向还没有调研过的职业。</p>';
    const clues = [];
    group.items.forEach((item) => {
      (item.track_clues || []).forEach((text) => {
        if (clues.length < 3) clues.push({ name: item.industry, text });
      });
    });
    return `<section class="mp-card mp-track">` +
      '<p class="mp-kicker">行业方向 · 这一段河岸</p>' +
      `<h3>${esc(def.key)}<span class="mp-chip-count">${group.items.length} 个职业 · 占 ${share}%</span></h3>` +
      `<p class="mp-meta">${esc(def.units)}</p>` +
      `<p class="mp-brief">${esc(def.brief)}</p>` +
      `<div class="mp-bar"><i style="width:${share}%"></i></div>` +
      '<h4>这个方向已调研的职业</h4>' +
      `<div class="mp-rows">${rows}</div>` +
      (clues.length ? '<h4>报告原文里的方向线索</h4><ul class="mp-clues">' +
        clues.map((clue) => `<li><strong>${esc(clue.name)}</strong>${esc(clip(clue.text, 100))}</li>`).join('') +
        '</ul>' : '') +
      '<p class="mp-disclaimer">以上是按调研对象把报告归到行业方向后的初步判断，不是行业就业统计。' +
      '具体门槛与薪酬请回到各报告的 A1 行业定义 / A10 岗位地图 / B1 目标岗位定位核对。</p>' +
      '<button type="button" class="mp-link" data-reset="1">← 看整张地图</button>' +
      '</section>';
  }

  function reportHtml() {
    const item = state.items.find((entry) => entry.run_id === state.activeRun);
    if (!item) {
      return '<section class="mp-card"><p class="mp-kicker">报告速览</p>' +
        '<h3>找不到这份报告</h3><p class="mp-muted">它可能已经被删除，或者地图数据还没刷新。</p>' +
        '<button type="button" class="mp-link" data-reset="1">← 回到整张地图</button></section>';
    }
    const numbers = (item.key_numbers || []).filter((entry) => entry && entry.value).map((entry) => (
      `<div><dt>${esc(clip(entry.label, 14))}</dt><dd>${esc(clip(entry.value, 22))}</dd></div>`
    )).join('');
    const actions = (item.top_actions || []).map((text) => `<li>${esc(clip(text, 78))}</li>`).join('') ||
      '<li class="mp-muted">这份报告没有给出行动项</li>';
    const cautions = (item.cautions || []).map((text) => `<li>${esc(clip(text, 78))}</li>`).join('') ||
      '<li class="mp-muted">这份报告没有列出警示</li>';
    const clues = (item.track_clues || []).map((text) => `<li>${esc(clip(text, 100))}</li>`).join('');
    const alternatives = (item.track_alternatives || []).map((text) => `<span>${esc(clip(text, 14))}</span>`).join('');
    const options = defs().map((entry) => (
      `<option value="${esc(entry.key)}"${entry.key === item.track ? ' selected' : ''}>${esc(entry.key)}</option>`
    )).join('');
    return `<section class="mp-card mp-report">` +
      `<p class="mp-kicker">调研报告速览 · ${esc(shortDate(item.generated_at))}</p>` +
      `<h3>${esc(item.industry)}${item.starred ? '<i class="mp-star">★</i>' : ''}</h3>` +
      `<p class="mp-verdict">${esc(item.verdict || '这份报告没有一句话结论')}</p>` +
      `<div class="mp-badges"><span>${esc(item.track)}</span>` +
      `<span>${item.sources} 个来源</span>${item.gaps ? `<span>${item.gaps} 处待核实</span>` : ''}</div>` +
      (numbers ? `<dl class="mp-numbers">${numbers}</dl>` : '') +
      '<h4>最关键的三件事</h4><ol class="mp-list">' + actions + '</ol>' +
      '<h4>最需要警惕</h4><ul class="mp-list">' + cautions + '</ul>' +
      (item.best_for && item.best_for.length ? `<p class="mp-fit"><strong>适合：</strong>${esc(clip(item.best_for.join('；'), 90))}</p>` : '') +
      (item.not_for && item.not_for.length ? `<p class="mp-fit"><strong>不适合：</strong>${esc(clip(item.not_for.join('；'), 90))}</p>` : '') +
      `<div class="mp-basis"><strong>分类依据</strong>${esc(clip(item.track_basis, 60) || '—')}` +
      ` <em>(${confidenceLabel(item.track_confidence)})</em>` +
      `${item.overridden ? ' · 你手动调整过' : ''}</div>` +
      (alternatives ? `<div class="mp-mentions"><strong>也可能接近</strong>${alternatives}</div>` : '') +
      (clues ? '<h4>报告里的方向线索</h4><ul class="mp-clues">' + clues + '</ul>' : '') +
      `<label class="mp-fix">把「${esc(clip(item.industry, 12))}」归到` +
      `<select data-track-select="${esc(item.run_id)}" aria-label="手动调整行业方向">${options}</select></label>` +
      '<div class="mp-actions">' +
      `<button type="button" class="btn primary sm" data-open-report="${esc(item.run_id)}">打开完整报告</button>` +
      '<button type="button" class="btn ghost sm" data-reset="1">收起纸签</button>' +
      '</div></section>';
  }

  function growthListHtml(growth) {
    return '<div class="mp-growth-list">' +
      growth.steps.map((step) => (
        `<button type="button" class="mp-growth-row is-${step.status}${state.activeGrowth === step.id ? ' is-active' : ''}" ` +
        `data-growth="${esc(step.id)}">` +
        `<span class="mp-growth-row-no">0${step.index + 1}</span>` +
        `<span class="mp-growth-row-name">${esc(step.label)}<small>${esc(step.node)}</small></span>` +
        `<span class="mp-growth-row-state">${growthStatusText(step.status)}</span>` +
        '</button>'
      )).join('') + '</div>';
  }

  function growthHtml() {
    const growth = growthPlan(state.profile);
    const step = growth.steps.find((entry) => entry.id === state.activeGrowth);
    if (!step) return overviewHtml(layout());
    return `<section class="mp-card mp-growth-detail">` +
      '<p class="mp-kicker">成长桥 · 第 ' + (step.index + 1) + ' / ' + growth.steps.length + ' 站</p>' +
      `<h3>${esc(step.label)}</h3>` +
      `<p class="mp-verdict">${growthStatusText(step.status)} · 当前阶段：${esc(growth.stage)}` +
      `${growth.estimated ? '（画像未填，按默认推算）' : ''}</p>` +
      `<p class="mp-fit"><strong>桥上节点：</strong>${esc(step.node)}</p>` +
      `<p class="mp-muted">${esc(step.description)}</p>` +
      '<h4>现在能做的</h4><ul class="mp-list">' +
      step.actions.map((text) => `<li>${esc(text)}</li>`).join('') + '</ul>' +
      '<p class="mp-disclaimer">这里按画像里的当前阶段给出粗略进度，不是个人档案；' +
      '具体时间以学校、学院和当年招聘/招生公告为准。</p>' +
      '<button type="button" class="mp-link" data-reset="1">← 回到整张地图</button>' +
      '</section>';
  }

  function allGroupsHtml(L) {
    const groups = L.groups.filter((group) => group.items.length);
    if (!groups.length) return '';
    return `<section class="mp-all"><h4>全部已调研职业 <span>${state.items.length}</span></h4>` +
      groups.map((group) => (
        `<details class="mp-group" data-list-group="${esc(group.def.key)}"${state.activeTrack === group.def.key ? ' open' : ''}>` +
        `<summary>${esc(group.def.key)} <span>${group.items.length}</span></summary>` +
        '<div class="mp-group-rows">' + group.items.map((item) => (
          `<button type="button" class="mp-row" data-run="${esc(item.run_id)}">` +
          `<span class="mp-row-name">${esc(item.industry)}</span>` +
          `<span class="mp-row-verdict">${esc(clip(item.verdict, 26))}</span></button>`
        )).join('') + '</div></details>'
      )).join('') + '</section>';
  }

  function emptyHtml() {
    return `<section class="mp-card mp-overview"><p class="mp-kicker">这条河还是空的</p>` +
      '<h3>先去调研第一个行业</h3>' +
      '<p class="mp-muted">每完成一份报告，河岸上就会多一张纸签，河也多一段被走过的路。</p>' +
      '<a class="btn primary sm" href="./">回到首页</a></section>';
  }

  function degradedNote() {
    if (state.source === 'demo') {
      return '<p class="mp-source-note">演示数据 · 仅用于看版式，启动服务后会换成你的真实报告。</p>';
    }
    if (state.source === 'offline-demo') {
      return '<p class="mp-source-note">没连上后端，现在显示的是演示数据；启动 web/api.py 后会换成你的真实报告。</p>';
    }
    if (state.source === 'reports' || state.source === 'local') {
      return '<p class="mp-source-note">地图接口没连上，行业方向暂未推断；启动 web/api.py 后会看到完整分析。</p>';
    }
    return '';
  }

  function renderPanel(L) {
    const panel = $('#mapPanel');
    if (!panel) return;
    let body;
    if (!state.items.length) body = emptyHtml();
    else if (state.activeRun) body = reportHtml();
    else if (state.activeTrack) body = trackHtml(L);
    else if (state.activeGrowth) body = growthHtml();
    else body = overviewHtml(L);
    panel.innerHTML = '<div class="mp-inner">' +
      (state.items.length ? chipsHtml() : '') + degradedNote() + body +
      (state.items.length ? allGroupsHtml(L) : '') + '</div>';
  }

  function renderStats() {
    const box = $('#mapStats');
    const total = state.items.length;
    const tracks = new Set(
      state.items.map((item) => item.track).filter((key) => key && key !== '待归类')
    ).size;
    const pending = state.items.filter((item) => item.track === '待归类').length;
    const growth = growthPlan(state.profile);
    const position = Math.max(1, Math.min(growth.current + 1, growth.steps.length));
    const currentStep = growth.steps[Math.min(growth.current, growth.steps.length - 1)];
    if (box) {
      box.innerHTML = `<div class="map-stat"><strong>${total}</strong><span>已调研职业</span></div>` +
        `<div class="map-stat"><strong>${tracks}</strong><span>覆盖方向</span></div>` +
        `<div class="map-stat"><strong>${pending}</strong><span>待归类</span></div>` +
        `<div class="map-stat map-stat-growth" title="按画像阶段估算：${esc(growth.stage)}">` +
        `<strong>${position}/${growth.steps.length}</strong>` +
        `<span>成长 · ${esc(currentStep.short)}</span></div>`;
    }
    const railCount = $('#railMapCount');
    if (railCount) railCount.textContent = total ? String(total) : '';
  }

  function syncScale() {
    const stage = $('#mapStage');
    if (!stage) return;
    const width = stage.getBoundingClientRect().width;
    if (width > 0) stage.style.setProperty('--map-k', (width / W).toFixed(5));
  }

  function render() {
    syncScale();
    const L = layout();
    renderStats();
    renderArt(L);
    renderDom(L);
    renderPanel(L);
    syncPanel();
  }

  /* ---------------- 交互 ---------------- */

  function clearHover() {
    state.hoverRun = '';
    $$('.map-node.is-hover').forEach((el) => el.classList.remove('is-hover'));
  }

  function syncHover(run) {
    $$('.map-node[data-run]').forEach((el) => {
      const match = Boolean(run) && el.dataset.run === run;
      el.classList.toggle('is-hover', match);
    });
  }

  function syncPanel() {
    const panel = $('#mapPanel');
    const toggle = $('#mapPanelToggle');
    const layout = $('.map-layout');
    if (layout) layout.classList.toggle('has-panel', state.panelOpen);
    if (panel) {
      panel.classList.toggle('is-open', state.panelOpen);
      panel.setAttribute('aria-hidden', state.panelOpen ? 'false' : 'true');
    }
    if (toggle) {
      toggle.setAttribute('aria-expanded', state.panelOpen ? 'true' : 'false');
      toggle.textContent = state.panelOpen ? '收起分析' : '分析面板';
    }
  }

  function openPanel() {
    state.panelOpen = true;
    syncPanel();
  }

  function closePanel() {
    state.panelOpen = false;
    syncPanel();
  }

  function togglePanel() {
    state.panelOpen = !state.panelOpen;
    syncPanel();
  }

  function selectRun(run) {
    state.activeRun = run;
    state.activeTrack = '';
    state.activeGrowth = '';
    state.forceRun = run;
    state.panelOpen = true;
    render();
    const panel = $('#mapPanel');
    if (panel) panel.scrollTop = 0;
  }

  function selectGroup(key, force) {
    state.activeTrack = force ? key : (state.activeTrack === key ? '' : key);
    state.activeRun = '';
    state.activeGrowth = '';
    state.panelOpen = true;
    render();
    const panel = $('#mapPanel');
    if (panel) panel.scrollTop = 0;
  }

  function selectGrowth(id) {
    state.activeGrowth = id;
    state.activeRun = '';
    state.activeTrack = '';
    state.panelOpen = true;
    render();
    const panel = $('#mapPanel');
    if (panel) panel.scrollTop = 0;
  }

  function resetView() {
    state.activeTrack = '';
    state.activeRun = '';
    state.activeGrowth = '';
    state.forceRun = '';
    state.query = '';
    state.panelOpen = WIDE_MAP.matches;
    const search = $('#mapSearch');
    if (search) search.value = '';
    render();
    const panel = $('#mapPanel');
    if (panel) panel.scrollTop = 0;
  }

  function openFullReport(run) {
    if (state.source === 'demo') {
      const note = $('#mapPanel .mp-source-note');
      if (note) { note.textContent = '演示数据没有对应的真实报告；启动服务后点这里就能打开完整报告。'; note.classList.add('is-flash'); }
      return;
    }
    location.hash = `#/report/${encodeURIComponent(run)}`;
  }

  function applyManualGroup(run, value) {
    if (!run || !value) return;
    state.overrides[run] = { ...(state.overrides[run] || {}), track: value };
    writeOverrides();
    state.items = applyOverrides(state.rawItems);
    state.tracks = countDefs(state.tracks, 'track');
    render();
  }

  function bind() {
    if (state.bound) return;
    const view = $('#viewMap');
    const stage = $('#mapStage');
    if (!view || !stage) return;
    state.bound = true;

    view.addEventListener('click', (event) => {
      if (event.target.closest('#mapPanelToggle')) { togglePanel(); return; }
      if (event.target.closest('#mapPanelClose')) { closePanel(); return; }

      const openButton = event.target.closest('[data-open-report]');
      if (openButton) { openFullReport(openButton.dataset.openReport); return; }

      const resetButton = event.target.closest('[data-reset]');
      if (resetButton) { resetView(); return; }

      const growthButton = event.target.closest('[data-growth]');
      if (growthButton) { selectGrowth(growthButton.dataset.growth); return; }

      const groupButton = event.target.closest('[data-group]');
      if (groupButton) { selectGroup(groupButton.dataset.group, groupButton.dataset.more === '1'); return; }

      const runButton = event.target.closest('[data-run]');
      if (runButton) { selectRun(runButton.dataset.run); return; }
    });

    view.addEventListener('change', (event) => {
      const select = event.target.closest('[data-track-select]');
      if (select) applyManualGroup(select.dataset.trackSelect, select.value);
    });

    view.addEventListener('pointerover', (event) => {
      const target = event.target.closest('[data-run]');
      const run = target ? target.dataset.run : '';
      if (run === state.hoverRun) return;
      state.hoverRun = run || '';
      syncHover(state.hoverRun);
    });
    view.addEventListener('pointerleave', clearHover);

    const search = $('#mapSearch');
    if (search) {
      search.addEventListener('input', () => {
        state.query = search.value || '';
        state.activeRun = '';
        render();
      });
    }

    const resetButton = $('#mapResetBtn');
    if (resetButton) resetButton.addEventListener('click', resetView);

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.panelOpen) closePanel();
    });

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => syncScale());
      observer.observe(stage);
    } else {
      window.addEventListener('resize', syncScale);
    }
  }

  async function onEnter(focusRunId) {
    bind();
    if (!state.loaded || state.dirty) await load();
    if (focusRunId) {
      state.activeRun = focusRunId;
      state.activeTrack = '';
      state.activeGrowth = '';
      state.forceRun = focusRunId;
      state.panelOpen = true;
    }
    render();
    const panel = $('#mapPanel');
    if (panel) panel.scrollTop = 0;
  }

  function invalidate() {
    state.dirty = true;
    state.loaded = false;
    state.forceRun = '';
  }

  window.CareerMap = { onEnter, invalidate, refresh: () => { invalidate(); return load(); } };

  // ?demo=map 时 app.js 不跑 boot，这里自己把示例地图画出来，
  // 并让左栏 / 顶栏两个入口都能切回地图视图。
  if (DEMO) {
    const start = () => {
      onEnter('');
      const jump = () => {
        $$('.view').forEach((el) => { el.hidden = el.dataset.view !== 'map'; });
        document.body.dataset.view = 'map';
        onEnter('');
      };
      [$('#mapBtn'), $('#mapTopBtn')].forEach((button) => {
        if (button) button.addEventListener('click', jump);
      });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  } else {
    state.overrides = readOverrides();
  }
})();
