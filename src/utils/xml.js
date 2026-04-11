/**
 * src/utils/xml.js
 * XML building utilities for profile context compilation.
 * Used by context.js to convert profile.json into an XML-tagged string
 * that is passed to the LLM. XML tagging improves extraction reliability
 * and directly mitigates "lost in the middle" attention degradation.
 * See Section 4.1 of the design document.
 */

/**
 * Escapes special XML characters in a string.
 * @param {string|number|boolean} value
 * @returns {string}
 */
export function escapeXml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Wraps content in an XML tag with optional attributes.
 * @param {string} tag - XML tag name
 * @param {string} content - Inner content (NOT escaped — caller is responsible)
 * @param {Record<string, string>} [attrs={}] - Tag attributes
 * @returns {string}
 */
export function wrapTag(tag, content, attrs = {}) {
  const attrStr = Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${escapeXml(v)}"`)
    .join('');
  return `<${tag}${attrStr}>${content}</${tag}>`;
}

/**
 * Builds the XML context string from a parsed profile.json object.
 * Returns both a section map (for per-section relevance scoring)
 * and the full combined XML string.
 *
 * @param {object} profile - Parsed profile.json
 * @param {object} [fieldOverrides={}] - Per-token privacy overrides (e.g. { includeGpa: true })
 * @returns {{ sections: Record<string, string>, fullXml: string }}
 */
export function buildProfileXml(profile, fieldOverrides = {}) {
  // Merge defaultSharePreferences with per-token fieldOverrides
  const prefs = { ...profile.defaultSharePreferences, ...fieldOverrides };

  // ── basic_info ──────────────────────────────────────────────
  const educationParts = [
    wrapTag('degree', escapeXml(profile.education?.degree ?? '')),
    wrapTag('institution', escapeXml(profile.education?.institution ?? '')),
    wrapTag('duration', escapeXml(profile.education?.duration ?? '')),
  ];
  if (prefs.includeGpa && profile.education?.gpa) {
    educationParts.push(wrapTag('gpa', escapeXml(profile.education.gpa)));
  }

  const linksParts = Object.entries(profile.links ?? {})
    .map(([k, v]) => wrapTag(k, escapeXml(v)));

  const basicInfoContent = [
    wrapTag('name', escapeXml(profile.name ?? '')),
    wrapTag('headline', escapeXml(profile.headline ?? '')),
    wrapTag('education', '\n    ' + educationParts.join('\n    ') + '\n  '),
    linksParts.length > 0
      ? wrapTag('links', '\n    ' + linksParts.join('\n    ') + '\n  ')
      : '',
  ].filter(Boolean).join('\n  ');

  const basicInfoSection = wrapTag('basic_info', '\n  ' + basicInfoContent + '\n');

  // ── skills ──────────────────────────────────────────────────
  const skillsList = (profile.skills ?? []).map(s => escapeXml(s)).join(', ');
  const skillsSection = wrapTag('skills', skillsList);

  // ── projects ────────────────────────────────────────────────
  const projectItems = (profile.projects ?? []).map(p => {
    const parts = [
      wrapTag('title', escapeXml(p.title ?? '')),
      wrapTag('period', escapeXml(p.period ?? '')),
      wrapTag('role', escapeXml(p.role ?? '')),
      wrapTag('tech', escapeXml((p.tech ?? []).join(', '))),
      wrapTag('description', escapeXml(p.description ?? '')),
    ];
    if (p.impact) parts.push(wrapTag('impact', escapeXml(p.impact)));
    if (p.repoUrl) parts.push(wrapTag('repoUrl', escapeXml(p.repoUrl)));

    return '  ' + wrapTag('project', '\n    ' + parts.join('\n    ') + '\n  ', { id: p.id ?? '' });
  });
  const projectsSection = wrapTag('projects', '\n' + projectItems.join('\n') + '\n');

  // ── experience ──────────────────────────────────────────────
  const roleItems = (profile.experience ?? []).map(e => {
    const parts = [
      wrapTag('title', escapeXml(e.title ?? '')),
      wrapTag('company', escapeXml(e.company ?? '')),
      wrapTag('duration', escapeXml(e.duration ?? '')),
      wrapTag('tech', escapeXml((e.tech ?? []).join(', '))),
      wrapTag('description', escapeXml(e.description ?? '')),
    ];
    return '  ' + wrapTag('role', '\n    ' + parts.join('\n    ') + '\n  ', { id: e.id ?? '' });
  });
  const experienceSection = wrapTag('experience', '\n' + roleItems.join('\n') + '\n');

  // ── achievements ────────────────────────────────────────────
  const achievementItems = (profile.achievements ?? [])
    .map(a => '  ' + wrapTag('item', escapeXml(a)));
  const achievementsSection = wrapTag('achievements', '\n' + achievementItems.join('\n') + '\n');

  // ── preferences (informational, not LLM-facing by default) ──
  const prefSection = profile.preferences ? wrapTag('preferences', [
    wrapTag('targetRoles', escapeXml((profile.preferences.targetRoles ?? []).join(', '))),
    wrapTag('targetIndustries', escapeXml((profile.preferences.targetIndustries ?? []).join(', '))),
    wrapTag('openToRelocation', String(profile.preferences.openToRelocation ?? false)),
  ].join('\n  ')) : null;

  // ── Assemble sections map (each section scored independently) ─
  const sections = {
    basic_info: basicInfoSection,
    skills: skillsSection,
    projects: projectsSection,
    experience: experienceSection,
    achievements: achievementsSection,
  };
  if (prefSection) sections.preferences = prefSection;

  // ── Full XML ─────────────────────────────────────────────────
  const fullXml = wrapTag(
    'candidate_profile',
    '\n' + Object.values(sections).join('\n') + '\n',
  );

  return { sections, fullXml };
}
