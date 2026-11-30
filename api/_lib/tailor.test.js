import { describe, expect, it } from "vitest";
import { sampleProfile } from "../../src/data/defaults";
import { buildTailorInput, findNewNumbers, mergeTailorRewrite } from "./tailor";

describe("tailor rewrite merge", () => {
  const firstBullet = sampleProfile.experience[0].bullets[0];

  it("sends only the text the model needs, without ids of companies or the photo", () => {
    const input = buildTailorInput({ ...sampleProfile, basics: { ...sampleProfile.basics, photo: "data:image/png;base64,AAA" } });
    expect(JSON.stringify(input)).not.toContain("base64");
    expect(input.experiences[0].bullets[0]).toEqual({ id: firstBullet.id, text: firstBullet.text });
  });

  it("keeps facts from the original profile and only replaces bullet text", () => {
    const merged = mergeTailorRewrite(sampleProfile, {
      summary: "",
      bullets: [{ id: firstBullet.id, text: "需求规划：新的说法", verificationRequired: false }],
    });
    expect(merged.experience[0].company).toBe(sampleProfile.experience[0].company);
    expect(merged.experience[0].bullets[0]).toMatchObject({
      text: "需求规划：新的说法",
      originalText: firstBullet.text,
    });
    expect(merged.basics.summary).toBe(sampleProfile.basics.summary);
  });

  it("treats whitespace/punctuation-only edits as no change", () => {
    const original = "流程拆解与AI提效：Clipping Report需逐条查原帖，单份约2小时";
    const profile = structuredClone(sampleProfile);
    profile.experience[0].bullets[0].text = original;
    const merged = mergeTailorRewrite(profile, {
      summary: "",
      bullets: [{ id: firstBullet.id, action: "rewrite", text: "流程拆解与 AI 提效：Clipping Report 需逐条查原帖，单份约 2 小时", reason: "", verificationRequired: false }],
    });
    expect(merged.experience[0].bullets[0].text).toBe(original);
    expect(merged.experience[0].bullets[0].verificationRequired).toBe(false);
  });

  it("keeps the original text when the model decides to keep, and passes the reason through", () => {
    const merged = mergeTailorRewrite(sampleProfile, {
      summary: "",
      bullets: [{ id: firstBullet.id, action: "keep", text: "随便改的", reason: "已直接体现需求规划能力", verificationRequired: false }],
    });
    expect(merged.experience[0].bullets[0]).toMatchObject({
      text: firstBullet.text,
      tailorReason: "已直接体现需求规划能力",
    });
  });

  it("passes JD gaps through so the user can add missing experience", () => {
    const merged = mergeTailorRewrite(sampleProfile, {
      summary: "",
      bullets: [],
      gaps: [{ requirement: "A/B 测试经验", reason: "简历未提及实验设计", evidenceHint: "课程或实习中的实验" }, { requirement: " ", reason: "", evidenceHint: "" }],
    });
    expect(merged.tailorGaps).toEqual([
      { requirement: "A/B 测试经验", reason: "简历未提及实验设计", evidenceHint: "课程或实习中的实验" },
    ]);
  });

  it("keeps bullets the model skipped unchanged", () => {
    const merged = mergeTailorRewrite(sampleProfile, { summary: "", bullets: [] });
    expect(merged.experience[0].bullets[0].text).toBe(firstBullet.text);
  });

  it("flags rewrites that introduce numbers not in the original", () => {
    expect(findNewNumbers("提升完成率", "提升完成率30%")).toEqual(["30"]);
    const merged = mergeTailorRewrite(sampleProfile, {
      summary: "",
      bullets: [{ id: firstBullet.id, text: "需求规划：推进 5 个版本交付", verificationRequired: false }],
    });
    expect(merged.experience[0].bullets[0].verificationRequired).toBe(true);
  });
});

describe("resume SOP skill", () => {
  it("is loaded by every endpoint that writes or judges resume content", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["tailor-resume", "condense-resume", "explain-match", "evidence-coach"]) {
      expect(readFileSync(`api/${file}.js`, "utf8")).toContain("RESUME_SOP");
    }
  });
});

describe("JD tailoring skill", () => {
  it("is loaded by the tailor endpoint and no longer lets unrelated bullets be kept as-is", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("api/tailor-resume.js", "utf8")).toContain("jdTailoringSkill(intensity)");
    const { JD_TAILORING_SKILL } = await import("./skills/jdTailoring.js");
    expect(JD_TAILORING_SKILL).toContain("可迁移");
    expect(JD_TAILORING_SKILL).not.toMatch(/无关.{0,10}keep/);
  });

  it("passes focus and overall strategy through to the UI", () => {
    const merged = mergeTailorRewrite(sampleProfile, { focus: ["数据分析", " "], overall: "按产品岗 改写", summary: "", bullets: [], gaps: [] });
    expect(merged.tailorFocus).toEqual(["数据分析"]);
    expect(merged.tailorOverall).toBe("按产品岗改写");
  });
});

import { bulletBody, findTitleOnlyRewrites } from "./tailor";

describe("title-only rewrite check", () => {
  const input = { experiences: [{ bullets: [{ id: "a", text: "渠道与 UGC 分析：用 SQL 将 60+ 个 UTM 来源归为 6 类入口" }] }] };

  it("extracts the body after the lead-in title", () => {
    expect(bulletBody("小标题：正文内容")).toBe("正文内容");
  });

  it("flags rewrites that only changed the title", () => {
    const flagged = findTitleOnlyRewrites(input, {
      bullets: [{ id: "a", action: "rewrite", text: "数据驱动增长分析：用SQL将60+个UTM来源归为6类入口" }],
    });
    expect(flagged.map((bullet) => bullet.id)).toEqual(["a"]);
  });

  it("does not flag real body rewrites or keeps", () => {
    expect(
      findTitleOnlyRewrites(input, {
        bullets: [{ id: "a", action: "rewrite", text: "增长数据分析：把 60+ 个 UTM 来源用 SQL 归为 6 类入口，对比各入口表现" }],
      }),
    ).toEqual([]);
    expect(findTitleOnlyRewrites(input, { bullets: [{ id: "a", action: "keep", text: "x" }] })).toEqual([]);
  });
});

describe("to-confirm list", () => {
  it("passes questions the user must confirm through to the UI", () => {
    const merged = mergeTailorRewrite(sampleProfile, { summary: "", bullets: [], gaps: [], toConfirm: ["资源库是你独立搭建的吗？", ""] });
    expect(merged.tailorToConfirm).toEqual(["资源库是你独立搭建的吗？"]);
  });
});

import { findWeakRewrites } from "./tailor";

describe("colloquial rewrite check", () => {
  const input = { experiences: [{ bullets: [{ id: "a", text: "选题复盘：复盘 33 篇历史稿件的收录情况，发现高收录选题后调整投稿方向" }] }] };
  it("flags rewrites that slip into spoken Chinese", () => {
    const flagged = findWeakRewrites(input, {
      bullets: [{ id: "a", action: "rewrite", text: "选题复盘：我帮团队把 33 篇稿件整理了一下，然后调整方向" }],
    });
    expect(flagged).toEqual([expect.objectContaining({ id: "a", issue: "colloquial" })]);
  });
  it("accepts resume-style rewrites", () => {
    expect(
      findWeakRewrites(input, {
        bullets: [{ id: "a", action: "rewrite", text: "内容数据复盘：复盘 33 篇历史稿件收录情况，识别高收录选题并调整投稿方向", termSwaps: [{ from: "发现", to: "识别" }] }],
      }),
    ).toEqual([]);
  });
});

import { composeBullet, materializeBullets, stripFirstPerson } from "./tailor";

describe("STAR assembly", () => {
  it("assembles title, situation, action and result in a fixed order", () => {
    expect(
      composeBullet({
        title: "流程拆解与 AI 提效",
        situation: "Clipping Report 需逐条查原帖，单份约 2 小时。",
        act: "拆解重复步骤后用 Trae 搭建素材处理 Agent，保留人工复核",
        result: "单份降至约 30 分钟，节省 75%",
      }),
    ).toBe("流程拆解与 AI 提效：Clipping Report 需逐条查原帖，单份约 2 小时，拆解重复步骤后用 Trae 搭建素材处理 Agent，保留人工复核；单份降至约 30 分钟，节省 75%");
  });

  it("skips empty parts cleanly", () => {
    expect(composeBullet({ title: "选题复盘", situation: "", act: "复盘 33 篇历史稿件", result: "" })).toBe("选题复盘：复盘 33 篇历史稿件");
  });

  it("removes first-person pronouns", () => {
    expect(stripFirstPerson("下载结果由我人工复核后再使用")).toBe("下载结果人工复核后再使用");
    expect(stripFirstPerson("我搭建了素材库，我们团队负责执行")).toBe("搭建了素材库，团队负责执行");
    expect(stripFirstPerson("准备自我介绍")).toBe("准备自我介绍");
  });

  it("keeps the original text for keep actions", () => {
    const [bullet] = materializeBullets([{ id: "a", action: "keep", title: "", situation: "", act: "", result: "" }], new Map([["a", "原文"]]));
    expect(bullet.text).toBe("原文");
  });
});

describe("entry removal advice and 本人", () => {
  it("passes remove suggestions through", () => {
    const merged = mergeTailorRewrite(sampleProfile, {
      summary: "", bullets: [], gaps: [], toConfirm: [],
      entries: [{ entryId: "exp_1", decision: "remove", reason: "与岗位关联弱" }, { entryId: "exp_2", decision: "keep", reason: "" }],
    });
    expect(merged.tailorRemovals).toEqual([{ entryId: "exp_1", reason: "与岗位关联弱" }]);
  });

  it("removes 由本人 / 本人 as well", () => {
    expect(stripFirstPerson("下载完成部分由本人逐张人工复核后再投入使用")).toBe("下载完成部分逐张人工复核后再投入使用");
    expect(stripFirstPerson("本人负责数据整理")).toBe("负责数据整理");
  });

  it("gives every experience group its entry id", () => {
    expect(buildTailorInput(sampleProfile).experiences[0].entryId).toBe(sampleProfile.experience[0].id);
  });
});

import { replaceInternalIds } from "./tailor";

describe("duplicate bullets, ids and summary", () => {
  const profile = {
    basics: { summary: "" },
    experience: [
      {
        id: "exp_1",
        company: "SMCP",
        bullets: [
          { id: "b1", text: "流程拆解与AI提效：用Trae搭建素材处理Agent，单份降至约30分钟" },
          { id: "b2", text: "素材处理Agent搭建：用Trae搭建素材处理Agent，人工复核后使用" },
        ],
      },
      { id: "exp_2", company: "美团", bullets: [{ id: "b3", text: "渠道复盘：编写SQL归为6类入口" }] },
    ],
    projects: [],
    customSections: [],
  };

  it("marks a duplicate bullet for removal without deleting it", () => {
    const merged = mergeTailorRewrite(profile, {
      bullets: [
        { id: "b1", action: "keep", text: profile.experience[0].bullets[0].text, reason: "" },
        { id: "b2", action: "remove", text: profile.experience[0].bullets[1].text, reason: "与'流程拆解与AI提效'一条重复" },
        { id: "b3", action: "remove", text: "渠道复盘：编写SQL归为6类入口", reason: "x" },
      ],
    });
    const [b1, b2] = merged.experience[0].bullets;
    expect(b1.tailorRemoveReason).toBeUndefined();
    expect(b2.tailorRemoveReason).toContain("重复");
    expect(b2.text).toBe(profile.experience[0].bullets[1].text);
    // 整段只有一条时不建议删
    expect(merged.experience[1].bullets[0].tailorRemoveReason).toBeUndefined();
  });

  it("replaces leaked internal ids with the bullet title", () => {
    const merged = mergeTailorRewrite(profile, {
      bullets: [],
      toConfirm: ["评友节是否做过 A/B 测试？可补入 b3。", "可补入 bullet_6"],
    });
    expect(merged.tailorToConfirm[1]).toBe("可补入");
    expect(replaceInternalIds("可补入 bullet_x", new Map([["bullet_x", "「渠道复盘」这条"]]))).toBe("可补入 「渠道复盘」这条");
  });

  it("does not add a summary when the resume has none", () => {
    const merged = mergeTailorRewrite(profile, { bullets: [], summary: "1–2 年增长运营经验" });
    expect(merged.basics.summary).toBe("");
  });
});

describe("too-long rewrites", () => {
  const input = {
    experiences: [
      {
        entryId: "e1",
        bullets: [
          { id: "a", text: "渠道复盘：编写SQL将60+个UTM来源归为6类入口，复盘31天曝光与CTR" },
          { id: "b", text: "海外达人：在Instagram、Facebook评估达人与受众匹配度" },
        ],
      },
    ],
  };
  it("flags a rewrite much longer than the original", () => {
    const weak = findWeakRewrites(input, {
      bullets: [
        { id: "a", action: "rewrite", text: "渠道转化归因分析：评友节期间60+个流量来源分散需要横向比较各入口的贡献，编写SQL将60+个UTM来源归为6类入口，复盘连续31天曝光、CTR及评价提交表现，评估入口贡献" },
      ],
    });
    expect(weak[0]?.issue).toBe("tooLong");
  });
  it("allows extra length when a duplicate was merged in", () => {
    const weak = findWeakRewrites(input, {
      bullets: [
        { id: "a", action: "rewrite", text: "渠道数据复盘：编写SQL将60+个UTM来源归为6类入口，复盘31天曝光与点击率；在Instagram、Facebook评估达人与受众匹配度", termSwaps: [{ from: "CTR", to: "点击率" }] },
        { id: "b", action: "remove", text: "", reason: "重复" },
      ],
    });
    expect(weak).toEqual([]);
  });
});

import { groundedRatio, skillBulletIds } from "./tailor";

describe("grounding checks", () => {
  const originals = new Map([
    ["w", "选题洞察与双语传播：复盘 33篇历史稿件的全球 Newsletter收录情况，发现新开业酒店资讯更易被选用，据此调整选题与投稿"],
    ["c", "剧情生成 Skill设计：针对 AI剧本编造场地设备、把传说当史实、NPC 只会固定对白，主导梳理质量标准并迭代 Skill"],
    ["s", "AI：Agent工作流（Trae/Codex）、Skill与 Prompt设计、LLM API、模型评测、AIGC（Midjourney）"],
  ]);
  it("drops an invented situation but keeps one taken from the original", () => {
    const [w, c] = materializeBullets(
      [
        { id: "w", action: "rewrite", title: "数据验证与选题决策", situation: "全球 Newsletter 投稿收录结果不一", act: "复盘 33 篇历史稿件收录情况，据此调整选题与投稿", result: "" },
        { id: "c", action: "rewrite", title: "模型边界判断", situation: "AI 剧本编造场地设备、把传说当史实", act: "主导梳理质量标准并迭代 Skill", result: "" },
      ],
      originals,
    );
    expect(w.text).toBe("数据验证与选题决策：复盘 33 篇历史稿件收录情况，据此调整选题与投稿");
    expect(c.text).toContain("AI 剧本编造场地设备");
    expect(groundedRatio("各 Campaign 投放数据口径不一", "统一 IMP、ENG 口径，独立完成 5个 Campaign 的 KOS 投后统计")).toBeLessThan(0.5);
  });
  it("keeps a skills line when the rewrite turns it into new prose", () => {
    const skillIds = skillBulletIds({ customSections: [{ title: "技能", items: [{ bullets: [{ id: "s" }] }] }] });
    const [prose] = materializeBullets(
      [{ id: "s", action: "rewrite", title: "Agent 方案与模型评测", situation: "", act: "设计 Agent 工作流与 Skill，调用 LLM API 并开展模型评测，使用 Midjourney 完成 AIGC 产出", result: "" }],
      originals,
      { skillIds },
    );
    expect(prose.action).toBe("keep");
    expect(prose.text).toBe(originals.get("s"));
    const [reordered] = materializeBullets(
      [{ id: "s", action: "rewrite", title: "AI", situation: "", act: "模型评测、LLM API、Agent工作流（Trae/Codex）、Skill与 Prompt设计", result: "" }],
      originals,
      { skillIds },
    );
    expect(reordered.action).toBe("rewrite");
  });
});

describe("borrowed details", () => {
  it("flags a rewrite that pulls in wording the original does not have", () => {
    const originals = new Map([["k", "达人筛选与市场复盘：为港台新马 4个市场设定 4项达人筛选标准，搭建 50人 KOL 资源库；按月整理双品牌 MIV 数据"]]);
    const [flagged] = materializeBullets(
      [{ id: "k", action: "rewrite", title: "客群筛选", situation: "", act: "按内容质量与互动表现等 4 项标准，为港台新马 4 个市场筛选合作达人并搭建 50 人资源库", result: "", reason: "x", verificationRequired: false }],
      originals,
    );
    expect(flagged.verificationRequired).toBe(true);
    expect(flagged.reason).toContain("核对");
  });
});


import { validTermSwaps } from "./tailor";

describe("industry wording", () => {
  it("keeps only swaps that really happened", () => {
    const swaps = validTermSwaps(
      [
        { from: "客诉", to: "售后问题" },
        { from: "VIP", to: "VIC 客户" },
        { from: "用户", to: "客户" },
      ],
      "分类跟进 82条奖品客诉，激励用户多写评价",
      "分类跟进 82 条奖品售后问题，激励用户多写评价",
    );
    expect(swaps).toEqual([{ from: "客诉", to: "售后问题" }]);
  });
  it("sends rewrites with no industry wording back for another pass", () => {
    const input = { experiences: [{ bullets: [{ id: "a", text: "活动履约与客诉：负责奖励名单整理与物流下单，分类跟进 82条奖品客诉" }] }] };
    const weak = findWeakRewrites(input, {
      bullets: [{ id: "a", action: "rewrite", text: "履约跟进：分类跟进 82条奖品客诉，负责奖励名单整理与物流下单", termSwaps: [] }],
    });
    expect(weak[0]?.issue).toBe("noTerms");
  });
  it("does not count swapped-in industry words as invented", () => {
    const originals = new Map([["a", "活动履约与客诉：负责奖励名单整理与物流下单，分类跟进 82条奖品客诉"]]);
    const [out] = materializeBullets(
      [{ id: "a", action: "rewrite", title: "售后跟进与客户关怀", situation: "", act: "分类跟进 82 条奖品售后问题，负责奖励名单整理与物流下单", result: "", termSwaps: [{ from: "客诉", to: "售后问题" }], reason: "r", verificationRequired: false }],
      originals,
    );
    expect(out.verificationRequired).toBe(false);
    expect(out.termSwaps).toEqual([{ from: "客诉", to: "售后问题" }]);
  });
});

describe("skills keep their method names", () => {
  it("reverts a skills line that renames 用户研究 to 客户研究", () => {
    const originals = new Map([["s", "运营与研究：活动运营、内容运营、用户分层、竞品分析、用户研究（问卷/访谈）｜Excel、SQL"]]);
    const skillIds = new Set(["s"]);
    const [out] = materializeBullets(
      [{ id: "s", action: "rewrite", title: "客户研究与分析", situation: "", act: "客户研究（问卷/访谈）、客户分层、竞品分析、活动运营、内容运营｜Excel、SQL", result: "", termSwaps: [{ from: "用户研究", to: "客户研究" }] }],
      originals,
      { skillIds },
    );
    expect(out.action).toBe("keep");
  });
});


import { jdTailoringSkill } from "./skills/jdTailoring.js";

describe("rewrite intensity", () => {
  it("bold mode allows stronger wording but keeps the hard lines", () => {
    const bold = jdTailoringSkill("bold");
    expect(bold).toContain("敢写模式");
    expect(bold).toContain("不能：编数字");
    expect(bold).not.toContain("{{WORDING_LIMITS}}");
    expect(jdTailoringSkill("safe")).toContain("宁可少换一个词");
  });
  it("bold mode keeps an added background but flags it", () => {
    const originals = new Map([["w", "选题洞察：复盘 33篇历史稿件的全球 Newsletter收录情况，据此调整选题与投稿"]]);
    const [out] = materializeBullets(
      [{ id: "w", action: "rewrite", title: "数据驱动选题", situation: "全球 Newsletter 投稿收录结果不一", act: "复盘 33 篇历史稿件收录情况，据此调整选题与投稿", result: "", termSwaps: [], reason: "r", verificationRequired: false }],
      originals,
      { intensity: "bold" },
    );
    expect(out.text).toContain("收录结果不一");
    expect(out.verificationRequired).toBe(true);
  });
});

describe("tool names", () => {
  it("sends back a rewrite that drops Trae", () => {
    const input = { experiences: [{ bullets: [{ id: "a", text: "流程拆解与 AI提效：拆解重复步骤后用 Trae搭建素材处理 Agent，单份降至约 30分钟" }] }] };
    const weak = findWeakRewrites(input, {
      bullets: [{ id: "a", action: "rewrite", text: "流程优化：拆解重复步骤后搭建素材处理工具，单份降至约 30分钟", termSwaps: [{ from: "Agent", to: "工具" }] }],
    });
    expect(weak[0]?.issue).toBe("lostTools");
  });
});

describe("bold mode does not leave experience bullets untouched", () => {
  const input = {
    experiences: [
      { entryId: "e1", type: "工作/实习", bullets: [{ id: "a", text: "渠道复盘：编写 SQL 归为 6类入口" }] },
      { entryId: "p1", type: "项目", bullets: [{ id: "b", text: "产品策划：撰写 7个核心模块 PRD" }] },
      { entryId: "s1", type: "技能", bullets: [{ id: "c", text: "语言：英语" }] },
    ],
  };
  const rewrite = {
    bullets: [
      { id: "a", action: "keep", text: "渠道复盘：编写 SQL 归为 6类入口" },
      { id: "b", action: "keep", text: "产品策划：撰写 7个核心模块 PRD" },
      { id: "c", action: "keep", text: "语言：英语" },
    ],
    entries: [{ entryId: "p1", decision: "remove", reason: "无关" }],
  };
  it("sends kept work bullets back only in bold mode", () => {
    expect(findWeakRewrites(input, rewrite, { intensity: "bold" }).map((b) => [b.id, b.issue])).toEqual([["a", "keptAsIs"]]);
    expect(findWeakRewrites(input, rewrite, { intensity: "safe" })).toEqual([]);
  });
});
