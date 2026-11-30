import { cleanResumeText } from "../../src/utils/cleanText.js";

/**
 * 简历改写只让模型返回「需要改的文字」，公司、日期、id 等事实字段永远不经过模型，
 * 由服务端合并回原档案。好处：
 * - 模型输出短很多，速度更快、更便宜、更少截断；
 * - 不可能把公司名、日期、条目数量"改错"；
 * - 模型可以把注意力集中在表达质量上。
 */

export const tailorRewriteJSONSchema = {
  type: "object",
  additionalProperties: false,
  required: ["focus", "vocabulary", "overall", "summary", "bullets", "gaps", "toConfirm", "entries"],
  properties: {
    vocabulary: {
      type: "object",
      additionalProperties: false,
      required: ["style", "terms"],
      properties: {
        style: { type: "string" },
        terms: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["generic", "industry"],
            properties: { generic: { type: "string" }, industry: { type: "string" } },
          },
        },
      },
    },
    entries: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["entryId", "decision", "reason"],
        properties: {
          entryId: { type: "string" },
          decision: { type: "string", enum: ["keep", "remove"] },
          reason: { type: "string" },
        },
      },
    },
    toConfirm: { type: "array", items: { type: "string" } },
    focus: { type: "array", items: { type: "string" } },
    overall: { type: "string" },
    summary: { type: "string" },
    gaps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["requirement", "reason", "evidenceHint"],
        properties: {
          requirement: { type: "string" },
          reason: { type: "string" },
          evidenceHint: { type: "string" },
        },
      },
    },
    bullets: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "action", "title", "situation", "act", "result", "termSwaps", "reason", "verificationRequired"],
        properties: {
          id: { type: "string" },
          action: { type: "string", enum: ["rewrite", "keep", "remove"] },
          title: { type: "string" },
          situation: { type: "string" },
          act: { type: "string" },
          result: { type: "string" },
          termSwaps: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["from", "to"],
              properties: { from: { type: "string" }, to: { type: "string" } },
            },
          },
          reason: { type: "string" },
          verificationRequired: { type: "boolean" },
        },
      },
    },
  },
};

/** 把档案压缩成模型需要看的最小上下文。 */
export function buildTailorInput(profile) {
  const groups = [];
  for (const item of profile.experience || []) {
    groups.push({
      entryId: item.id,
      type: "工作/实习",
      heading: [item.company, item.role, [item.startDate, item.endDate].filter(Boolean).join("–")]
        .filter(Boolean)
        .join(" | "),
      bullets: (item.bullets || []).filter((b) => b.text?.trim()).map((b) => ({ id: b.id, text: cleanResumeText(b.text) })),
    });
  }
  for (const item of profile.projects || []) {
    groups.push({
      entryId: item.id,
      type: "项目",
      heading: [item.name, item.role, item.stack].filter(Boolean).join(" | "),
      bullets: (item.bullets || []).filter((b) => b.text?.trim()).map((b) => ({ id: b.id, text: cleanResumeText(b.text) })),
    });
  }
  for (const section of profile.customSections || []) {
    for (const item of section.items || []) {
      groups.push({
        entryId: item.id,
        type: section.title || "其他",
        heading: [item.title, item.subtitle].filter(Boolean).join(" | "),
        bullets: (item.bullets || []).filter((b) => b.text?.trim()).map((b) => ({ id: b.id, text: cleanResumeText(b.text) })),
      });
    }
  }
  return {
    targetRole: profile.basics?.targetRole || "",
    // 简历抬头已有的链接（GitHub、作品集等），免得模型再问"能不能附 GitHub"
    links: [profile.basics?.links, profile.basics?.extraContact].map((value) => String(value || "").trim()).filter(Boolean),
    summary: profile.basics?.summary || "",
    education: (profile.education || []).map((e) =>
      [e.school, e.degree, e.field].filter(Boolean).join(" "),
    ),
    skills: profile.skills || [],
    experiences: groups.filter((group) => group.bullets.length),
  };
}

/** 去掉空格和标点后比较：只改了空格、标点的不算修改。 */
export function isSameWording(a, b) {
  const strip = (value) =>
    String(value || "").replace(/[\s，。、；：！？,.;:!?“”"'‘’（）()【】\[\]—–-]/g, "").toLowerCase();
  return strip(a) === strip(b);
}

/** 把模型返回的改写合并回完整档案，输出与旧接口相同的结构，并附上每条的修改理由。 */
export function mergeTailorRewrite(profile, rewrite) {
  const byId = new Map(
    (rewrite?.bullets || [])
      .filter((bullet) => bullet?.id && String(bullet.text || "").trim())
      .map((bullet) => [bullet.id, bullet]),
  );
  const removeById = new Map(
    (rewrite?.bullets || []).filter((bullet) => bullet?.action === "remove").map((bullet) => [bullet.id, bullet]),
  );
  const labels = bulletLabels(profile);
  const tidy = (value) => cleanResumeText(replaceInternalIds(String(value || ""), labels));
  // 同一段经历里重复的条目：模型给 remove。只作为建议显示，不自动删；整段只剩一条时不建议删
  const removeReasonFor = (bullets, bullet) => {
    const next = byId.get(bullet.id) || removeById.get(bullet.id);
    if (next?.action !== "remove" || bullets.length < 2) return "";
    return cleanResumeText(String(next.reason || "")) || "与同一段经历里的另一条内容重复";
  };
  const mapBullets = (bullets = []) =>
    bullets.map((bullet) => {
      const removeReason = removeReasonFor(bullets, bullet);
      if (removeReason) {
        return {
          ...bullet,
          originalText: bullet.text,
          tailorReason: "",
          tailorRemoveReason: removeReason,
          verificationRequired: false,
        };
      }
      const next = byId.get(bullet.id);
      const proposed = next ? stripFirstPerson(cleanResumeText(next.text)) : bullet.text;
      // 模型说保留、或者只动了空格标点：一律视为未修改，原文原样保留
      const unchanged = !next || next.action === "keep" || isSameWording(bullet.text, proposed);
      const text = unchanged ? bullet.text : proposed;
      return {
        ...bullet,
        originalText: bullet.text,
        text,
        tailorReason: String(next?.reason || "").trim(),
        tailorTermSwaps: unchanged ? [] : validTermSwaps(next?.termSwaps, bullet.text, text),
        // 模型自己标记需要核实，或者改写里出现了原文没有的数字，都要求用户确认
        verificationRequired:
          !unchanged &&
          (Boolean(next?.verificationRequired) || findNewNumbers(bullet.text, text).length > 0),
      };
    });

  const gaps = (rewrite?.gaps || [])
    .filter((gap) => String(gap?.requirement || "").trim())
    .slice(0, 5)
    .map((gap) => ({
      requirement: gap.requirement.trim(),
      reason: tidy(gap.reason),
      evidenceHint: tidy(gap.evidenceHint),
    }));

  return {
    ...profile,
    tailorGaps: gaps,
    tailorFocus: (rewrite?.focus || []).map((item) => String(item).trim()).filter(Boolean).slice(0, 5),
    tailorOverall: cleanResumeText(String(rewrite?.overall || "")),
    tailorVocabulary: {
      style: cleanResumeText(String(rewrite?.vocabulary?.style || "")),
      terms: (rewrite?.vocabulary?.terms || [])
        .map((term) => ({ generic: cleanResumeText(String(term?.generic || "")), industry: cleanResumeText(String(term?.industry || "")) }))
        // 去掉"复盘 → 复盘"和带括号备注的无效条目
        .filter((term) => term.generic && term.industry && term.generic !== term.industry && !/[（(]/.test(term.industry))
        .slice(0, 10),
    },
    tailorRemovals: (rewrite?.entries || [])
      .filter((entry) => entry?.decision === "remove" && String(entry.entryId || "").trim())
      .map((entry) => ({ entryId: entry.entryId, reason: cleanResumeText(String(entry.reason || "")) })),
    tailorToConfirm: (rewrite?.toConfirm || []).map((item) => tidy(item)).filter(Boolean).slice(0, 8),
    basics: {
      ...profile.basics,
      // 原简历没有摘要就不加：她的版式没有摘要行，模型也容易照抄 JD 的"1–2 年经验"
      summary: profile.basics?.summary
        ? cleanResumeText(String(rewrite?.summary || "")) || profile.basics.summary
        : "",
    },
    experience: (profile.experience || []).map((item) => ({ ...item, bullets: mapBullets(item.bullets) })),
    projects: (profile.projects || []).map((item) => ({ ...item, bullets: mapBullets(item.bullets) })),
    customSections: (profile.customSections || []).map((section) => ({
      ...section,
      items: (section.items || []).map((item) => ({ ...item, bullets: mapBullets(item.bullets) })),
    })),
  };
}

/** 每条 bullet 的可读名字（小标题），用来替换模型偶尔漏出来的内部 id。 */
function bulletLabels(profile) {
  const labels = new Map();
  const collect = (items = []) =>
    items.forEach((item) =>
      (item.bullets || []).forEach((bullet) => {
        const title = String(bullet.text || "").match(/^([^：:]{2,18})[：:]/)?.[1]?.trim();
        labels.set(bullet.id, title ? `「${cleanResumeText(title)}」这条` : "对应的那条经历");
      }),
    );
  collect(profile.experience);
  collect(profile.projects);
  (profile.customSections || []).forEach((section) => collect(section.items));
  return labels;
}

/** "可补入 bullet_6" → "可补入「本地生活用户增长」这条"；认不出的 id 直接去掉。 */
export function replaceInternalIds(text, labels = new Map()) {
  return String(text || "")
    .replace(/[（(]?\b((?:bullet|item|exp|edu|custom)_[A-Za-z0-9_]+)\b[）)]?/g, (match, id) => labels.get(id) || "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** 找出模型改写中新出现、原文里没有的数字——这是最常见的"编造"。 */
export function findNewNumbers(original, rewritten) {
  const numbers = (text) => new Set(String(text || "").match(/\d+(?:\.\d+)?/g) || []);
  const before = numbers(original);
  return [...numbers(rewritten)].filter((value) => !before.has(value));
}

/** 小标题之后的正文部分。 */
export function bulletBody(text) {
  const value = String(text || "");
  const match = value.match(/^[^：:]{2,18}[：:]\s*(.+)$/s);
  return match ? match[1] : value;
}

const TOOL_NAMES = ["Trae", "Codex", "Cursor", "Claude", "Copilot", "SQL", "Python", "Excel", "SPSS", "Midjourney", "Agent", "Zod", "Figma", "Axure", "LLM"].map(
  (name) => new RegExp(`\\b${name}\\b`, "i"),
);

const COLLOQUIAL = /帮忙|搞定?|弄好?|一下|然后|挺|比较好/;

/** 标记为 rewrite、但正文和原文一样（只换了小标题）的条目。 */
export function findTitleOnlyRewrites(input, rewrite) {
  return findWeakRewrites(input, rewrite).filter((bullet) => bullet.issue === "titleOnly");
}

/**
 * 需要退回重写的改写：只换了小标题（titleOnly）、写成了口语（colloquial），、比原文长太多（tooLong）、一个行业说法都没换（noTerms），敢写模式下还包括原样保留的经历条目（keptAsIs）。
 * 原文本来就有的口语词不算新问题。
 */
export function findWeakRewrites(input, rewrite, { intensity = "safe" } = {}) {
  const lengthFactor = intensity === "bold" ? 1.3 : 1.2;
  const originals = new Map(input.experiences.flatMap((group) => group.bullets.map((bullet) => [bullet.id, bullet.text])));
  const groupOf = new Map(
    input.experiences.flatMap((group) => group.bullets.map((bullet) => [bullet.id, group.bullets.map((item) => item.id)])),
  );
  const actions = new Map((rewrite?.bullets || []).map((bullet) => [bullet.id, bullet.action]));
  // 敢写模式：工作/项目经历里原样保留的条目也退回重写（模型有时一半都选 keep）；
  // 技能栏、整段建议删掉的经历除外
  const removedEntries = new Set((rewrite?.entries || []).filter((entry) => entry?.decision === "remove").map((entry) => entry.entryId));
  const rewritable = new Set(
    input.experiences
      .filter((group) => (group.type === "工作/实习" || group.type === "项目") && !removedEntries.has(group.entryId))
      .flatMap((group) => group.bullets.map((bullet) => bullet.id)),
  );
  return (rewrite?.bullets || []).flatMap((bullet) => {
    if (intensity === "bold" && bullet.action === "keep" && rewritable.has(bullet.id)) return [{ ...bullet, issue: "keptAsIs" }];
    if (bullet.action !== "rewrite" || !originals.has(bullet.id)) return [];
    const original = originals.get(bullet.id);
    if (isSameWording(bulletBody(original), bulletBody(bullet.text))) return [{ ...bullet, issue: "titleOnly" }];
    if (COLLOQUIAL.test(bullet.text)) return [{ ...bullet, issue: "colloquial" }];
    // 改写比原文长太多会把整页挤到最小字号（实测：13 条全改写后标准版式排不进一页）
    // 合并了重复条目的那条，允许加上被合并那条的长度
    const size = (value) => bulletBody(value).replace(/\s/g, "").length;
    const merged = (groupOf.get(bullet.id) || [])
      .filter((id) => id !== bullet.id && actions.get(id) === "remove")
      .reduce((sum, id) => sum + size(originals.get(id)), 0);
    if (size(bullet.text) > (size(original) + merged) * lengthFactor + 6) return [{ ...bullet, issue: "tooLong" }];
    // 工具名被换掉或删掉（"用 Trae 搭建 Agent"→"搭建工具"）：工具名是硬证据，不能丢
    const lost = TOOL_NAMES.filter((name) => name.test(original) && !name.test(bullet.text));
    if (lost.length) return [{ ...bullet, issue: "lostTools" }];
    // 没换任何行业说法：句子还是原行业的口吻
    if (!validTermSwaps(bullet.termSwaps, original, bullet.text).length) return [{ ...bullet, issue: "noTerms" }];
    return [];
  });
}

export const bodyRedoJSONSchema = {
  type: "object",
  additionalProperties: false,
  required: ["bullets"],
  properties: { bullets: tailorRewriteJSONSchema.properties.bullets },
};

const TRAILING_PUNCT = /[，,；;。.、：:\s]+$/;
const LEADING_PUNCT = /^[，,；;。.、：:\s]+/;

/**
 * 去掉第一人称。简历书面体不写主语："由我人工复核" → "人工复核"，"我们团队" → "团队"。
 */
export function stripFirstPerson(text) {
  return String(text || "")
    .replace(/由我们?|由本人|由笔者/g, "")
    .replace(/本人(?=[\u4e00-\u9fff])/g, "")
    .replace(/我们的?团队/g, "团队")
    .replace(/我们/g, "团队")
    .replace(/(^|[，；。：、\s])我(?=[\u4e00-\u9fff])/g, "$1")
    .replace(/(?<![自])我(?=[\u4e00-\u9fff])/g, "")
    .replace(/，，|；；/g, (match) => match[0]);
}

const part = (value) => stripFirstPerson(cleanResumeText(String(value || ""))).replace(LEADING_PUNCT, "").replace(TRAILING_PUNCT, "");

/**
 * 把模型给出的 STAR 三段拼成一条简历 bullet，结构由程序保证：
 * 小标题：场景/问题，判断与关键动作；结果/产出
 */
export function composeBullet({ title, situation, act, result }) {
  const lead = part(title);
  const body = [part(situation), part(act)].filter(Boolean).join("，");
  const tail = part(result);
  const text = [body, tail].filter(Boolean).join("；");
  return lead ? `${lead}：${text}` : text;
}

/** 文字切成"词"：中文按相邻两字，英文按单词，数字整体。用来粗略判断一句话的内容是不是原文里有的。 */
function tokens(text) {
  const value = String(text || "").toLowerCase();
  const result = [];
  for (const run of value.match(/[\u3400-\u9fff]+/g) || []) {
    if (run.length === 1) result.push(run);
    for (let i = 0; i < run.length - 1; i += 1) result.push(run.slice(i, i + 2));
  }
  result.push(...(value.match(/[a-z]+|\d+(?:\.\d+)?/g) || []));
  return result;
}

/** text 里有多大比例的词能在 original 里找到（1 = 全部来自原文）。 */
export function groundedRatio(text, original) {
  const list = tokens(text);
  if (!list.length) return 1;
  const source = String(original || "").toLowerCase();
  return list.filter((token) => source.includes(token)).length / list.length;
}

/**
 * 模型输出 → 带 text 的 bullet：keep/remove 用原文，rewrite 按 STAR 拼装。
 * 两道程序检查（提示词管不住时兜底）：
 * - situation 大半是原文没有的说法（"收录结果不一""数据口径不一"这类自编背景，原文词占比不到一半），直接去掉；
 * - 技能栏只能删减、调顺序，改写里出现原文没有的内容就保留原文；
 * - 其他条目正文里原文词占比低于 75%，标成"需核实"。
 */
export function materializeBullets(bullets = [], originals = new Map(), { skillIds = new Set(), intensity = "safe" } = {}) {
  const bold = intensity === "bold";
  return bullets.map((bullet) => {
    const original = originals.get(bullet.id);
    if ((bullet.action === "keep" || bullet.action === "remove") && originals.has(bullet.id)) {
      return { ...bullet, text: original };
    }
    if (!originals.has(bullet.id)) return { ...bullet, text: composeBullet(bullet) };
    // 换成行业说法的词（"客诉"→"售后跟进"）：from 必须是原文里的词，换上去的说法不算"原文没有"
    // 技能栏不换词（"用户研究"是方法名，不能变成"客户研究"）
    const swaps = skillIds.has(bullet.id) && !bold ? [] : validTermSwaps(bullet.termSwaps, original);
    const source = [original, ...swaps.map((swap) => swap.to)].join(" ");
    // 稳妥：自编背景直接去掉；敢写：保留，但标出来让候选人确认
    const situationGrounded = groundedRatio(bullet.situation, source) >= 0.5;
    const situation = situationGrounded || bold ? bullet.situation : "";
    const text = composeBullet({ ...bullet, situation });
    const grounded = groundedRatio(bulletBody(text), source);
    const renamed = !bold && skillIds.has(bullet.id) && (bullet.termSwaps || []).some((swap) => swap?.from && String(original).includes(swap.from) && !text.includes(swap.from));
    if (skillIds.has(bullet.id) && (grounded < 0.85 || renamed)) {
      return { ...bullet, action: "keep", text: original, termSwaps: [], reason: "改写加了原文没有的内容，这条先保留原文" };
    }
    // 正文里有四分之一以上的说法原文找不到（常见是把别的经历里的细节搬过来），标成需要核实
    if (grounded < 0.75 || (bold && !situationGrounded && situation)) {
      return {
        ...bullet,
        situation,
        text,
        termSwaps: swaps,
        verificationRequired: true,
        reason: `${String(bullet.reason || "").trim()}（${bold ? "这条写得比原文更足，请确认面试时讲得出来" : "有原文里没有的说法，请逐字核对"}）`,
      };
    }
    return { ...bullet, situation, text, termSwaps: swaps };
  });
}

/** 只留下真的发生了的换词：from 在原文里、to 出现在改写里、两者不同。 */
export function validTermSwaps(swaps = [], original = "", rewritten = null) {
  const seen = new Set();
  // 小标题整体换掉不算换词（小标题本来就会改）
  const title = String(original).match(/^([^：:]{2,18})[：:]/)?.[1]?.trim() || "";
  return (swaps || [])
    .map((swap) => ({ from: cleanResumeText(String(swap?.from || "")), to: cleanResumeText(String(swap?.to || "")) }))
    .filter((swap) => swap.from && swap.to && swap.from !== swap.to && swap.from !== title && String(original).includes(swap.from))
    .filter((swap) => rewritten === null || String(rewritten).includes(swap.to))
    .filter((swap) => (seen.has(swap.from) ? false : seen.add(swap.from)))
    .slice(0, 4);
}

/** 技能类条目（自定义栏目标题含"技能"/"skill"）的 bullet id。 */
export function skillBulletIds(profile) {
  return new Set(
    (profile.customSections || [])
      .filter((section) => /技能|skill/i.test(section.title || ""))
      .flatMap((section) => (section.items || []).flatMap((item) => (item.bullets || []).map((bullet) => bullet.id))),
  );
}
