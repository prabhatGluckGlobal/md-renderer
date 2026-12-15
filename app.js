(() => {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Markdown parser                                                     */
  /* ------------------------------------------------------------------ */

  const HTML_ESCAPES = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function sanitizeUrl(raw, options = {}) {
    let url = String(raw ?? '').trim();
    if (!url) return null;

    if (url.startsWith('<') && url.endsWith('>')) {
      url = url.slice(1, -1).trim();
    }

    url = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!url) return null;

    const lower = url.toLowerCase();
    if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
      return null;
    }

    if (options.image) {
      if (/^https?:\/\//i.test(url)) return url;
      if (/^data:image\/(?!svg)[a-z0-9.+-]+[;,]/i.test(url)) return url;
    } else if (/^(?:https?:|mailto:|tel:)/i.test(url)) {
      return url;
    }

    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null;

    if (options.image || url.startsWith('#') || url.startsWith('/') || /^\.{0,2}\//.test(url)) {
      return url;
    }

    return url;
  }

  function stripInlineMarkdown(value) {
    return String(value)
      .replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, '$1')
      .replace(/[`*_~]/g, '')
      .trim();
  }

  function parseLinkTarget(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return null;

    if (text.startsWith('<')) {
      const end = text.indexOf('>');
      if (end === -1) return null;

      const href = text.slice(1, end).trim();
      if (!href) return null;

      const rest = text.slice(end + 1).trim();
      if (!rest) return { href, title: '' };

      const titleMatch = rest.match(/^["']([\s\S]*)["']$/);
      if (!titleMatch) return null;
      return { href, title: titleMatch[1] };
    }

    const match = text.match(/^(\S+?)(?:\s+["']([\s\S]*)["'])?$/);
    if (!match) return null;
    return { href: match[1], title: match[2] || '' };
  }

  function parseInlineLink(input, start, isImage) {
    const openBracket = isImage ? start + 1 : start;
    if (input[openBracket] !== '[') return null;

    let depth = 0;
    let closeLabel = -1;

    for (let index = openBracket; index < input.length; index += 1) {
      const character = input[index];
      if (character === '\\') {
        index += 1;
        continue;
      }
      if (character === '[') {
        depth += 1;
      } else if (character === ']') {
        depth -= 1;
        if (depth === 0) {
          closeLabel = index;
          break;
        }
      }
    }

    if (closeLabel === -1 || input[closeLabel + 1] !== '(') return null;

    let parenDepth = 0;
    let closeParen = -1;

    for (let index = closeLabel + 1; index < input.length; index += 1) {
      const character = input[index];
      if (character === '\\') {
        index += 1;
        continue;
      }
      if (character === '(') {
        parenDepth += 1;
      } else if (character === ')') {
        parenDepth -= 1;
        if (parenDepth === 0) {
          closeParen = index;
          break;
        }
      }
    }

    if (closeParen === -1) return null;

    const labelRaw = input.slice(openBracket + 1, closeLabel);
    const targetRaw = input.slice(closeLabel + 2, closeParen).trim();
    const target = parseLinkTarget(targetRaw);
    if (!target) return null;

    if (isImage) {
      const src = sanitizeUrl(target.href, { image: true });
      const alt = stripInlineMarkdown(labelRaw);

      if (!src) {
        return { html: escapeHtml(alt), end: closeParen + 1 };
      }

      const title = target.title ? ` title="${escapeHtml(target.title)}"` : '';
      return {
        html: `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${title}>`,
        end: closeParen + 1,
      };
    }

    const label = renderInline(labelRaw);
    const href = sanitizeUrl(target.href);
    if (!href) return { html: label, end: closeParen + 1 };

    const title = target.title ? ` title="${escapeHtml(target.title)}"` : '';
    const external = /^https?:\/\//i.test(href);
    return {
      html: `<a href="${escapeHtml(href)}"${title}${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`,
      end: closeParen + 1,
    };
  }

  let emphasisSequence = 0;

  function applyEmphasis(source) {
    const callId = (emphasisSequence += 1);
    const tokenStart = `\u0000em${callId}:`;
    const stash = [];

    const protect = (html) => {
      const index = stash.length;
      stash.push(html);
      return `${tokenStart}${index}\u0000`;
    };

    const resolve = (value) => value.replace(
      new RegExp(`${escapeRegExp(tokenStart)}(\\d+)\\u0000`, 'g'),
      (_, index) => stash[Number(index)] || '',
    );

    const wrap = (tag, inner) => {
      const processed = resolve(applyEmphasis(inner));
      return protect(`<${tag}>${processed}</${tag}>`);
    };

    let output = String(source);

    output = output.replace(/~~(?=\S)([\s\S]*?\S)~~/g, (_, inner) => wrap('del', inner));

    output = output.replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, (_, inner) => {
      const processed = resolve(applyEmphasis(inner));
      return protect(`<strong><em>${processed}</em></strong>`);
    });

    output = output.replace(/(^|[^\w])___(?=\S)([\s\S]*?\S)___(?!\w)/g, (match, prefix, inner) => {
      const processed = resolve(applyEmphasis(inner));
      return prefix + protect(`<strong><em>${processed}</em></strong>`);
    });

    output = output.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, (_, inner) => wrap('strong', inner));
    output = output.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, (match, prefix, inner) => prefix + wrap('strong', inner));

    output = output.replace(/\*(?=\S)([\s\S]*?\S)\*/g, (_, inner) => wrap('em', inner));
    output = output.replace(/(^|[^\w])_(?=\S)([\s\S]*?\S)_(?!\w)/g, (match, prefix, inner) => prefix + wrap('em', inner));

    return resolve(output);
  }

  function restoreInlineTokens(value, stash) {
    return value.replace(/\u0000(\d+)\u0000/g, (_, index) => stash[Number(index)] || '');
  }

  function renderInline(source) {
    const input = String(source ?? '').replace(/[\u0000\u0001]/g, '');
    const stash = [];
    let output = '';
    let index = 0;

    const save = (html) => {
      const tokenIndex = stash.length;
      stash.push(html);
      return `\u0000${tokenIndex}\u0000`;
    };

    while (index < input.length) {
      const character = input[index];

      if (character === '\\') {
        const next = input[index + 1];
        if (next && /[\\`*_{}\[\]()#+\-.!>~|]/.test(next)) {
          output += save(escapeHtml(next));
          index += 2;
          continue;
        }
        output += character;
        index += 1;
        continue;
      }

      if (character === '`') {
        let runLength = 1;
        while (input[index + runLength] === '`') runLength += 1;

        const marker = '`'.repeat(runLength);
        const close = input.indexOf(marker, index + runLength);

        if (close !== -1) {
          let code = input.slice(index + runLength, close).replace(/\n/g, ' ');
          if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
            code = code.slice(1, -1);
          }
          output += save(`<code>${escapeHtml(code)}</code>`);
          index = close + runLength;
          continue;
        }

        output += marker;
        index += runLength;
        continue;
      }

      if (character === '!' && input[index + 1] === '[') {
        const parsed = parseInlineLink(input, index, true);
        if (parsed) {
          output += save(parsed.html);
          index = parsed.end;
          continue;
        }
      }

      if (character === '[') {
        const parsed = parseInlineLink(input, index, false);
        if (parsed) {
          output += save(parsed.html);
          index = parsed.end;
          continue;
        }
      }

      if (character === '<') {
        const close = input.indexOf('>', index + 1);
        if (close !== -1) {
          const candidate = input.slice(index + 1, close).trim();
          if (/^(?:https?:\/\/|mailto:)[^\s<>]+$/i.test(candidate)) {
            const href = sanitizeUrl(candidate);
            if (href) {
              const label = candidate.replace(/^mailto:/i, '');
              output += save(
                `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`,
              );
              index = close + 1;
              continue;
            }
          }
        }
      }

      output += character;
      index += 1;
    }

    let text = escapeHtml(output);
    text = text.replace(/ {2,}\n/g, '\u0001');
    text = text.replace(/\\\n/g, '\u0001');
    text = text.replace(/\n/g, ' ');
    text = applyEmphasis(text);
    text = text.replace(/\u0001/g, '<br>');

    return restoreInlineTokens(text, stash);
  }

  function isBlank(line) {
    return /^[ \t]*$/.test(line);
  }

  function leadingSpaces(line) {
    const match = line.match(/^ */);
    return match ? match[0].length : 0;
  }

  function isHorizontalRule(line) {
    return /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
  }

  function isAtxHeading(line) {
    return /^ {0,3}#{1,6}(?:[ \t]+|$)/.test(line);
  }

  function isFence(line) {
    return /^ {0,3}(?:`{3,}|~{3,})/.test(line);
  }

  function isListMarker(line) {
    return /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/.test(line);
  }

  function splitTableRow(line) {
    let value = line.trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);

    const cells = [];
    let current = '';

    for (let index = 0; index < value.length; index += 1) {
      const character = value[index];
      if (character === '\\' && value[index + 1] === '|') {
        current += '|';
        index += 1;
        continue;
      }
      if (character === '|') {
        cells.push(current.trim());
        current = '';
        continue;
      }
      current += character;
    }

    cells.push(current.trim());
    return cells;
  }

  function isTableStart(lines, index) {
    if (index + 1 >= lines.length) return false;

    const headerLine = lines[index];
    const delimiterLine = lines[index + 1];

    if (!headerLine.includes('|') || !delimiterLine.includes('|')) return false;

    const headerCells = splitTableRow(headerLine);
    const delimiterCells = splitTableRow(delimiterLine);

    if (headerCells.length !== delimiterCells.length || delimiterCells.length === 0) {
      return false;
    }

    return delimiterCells.every((cell) => /^:?-{3,}:?$/.test(cell));
  }

  function startsBlock(lines, index) {
    const line = lines[index];
    return (
      isFence(line) ||
      isAtxHeading(line) ||
      isHorizontalRule(line) ||
      /^ {0,3}>/.test(line) ||
      isListMarker(line) ||
      isTableStart(lines, index)
    );
  }

  function alignmentStyle(alignment) {
    return alignment ? ` style="text-align: ${alignment}"` : '';
  }

  function parseTable(lines, start) {
    const headerCells = splitTableRow(lines[start]);
    const delimiterCells = splitTableRow(lines[start + 1]);
    const alignments = delimiterCells.map((cell) => {
      const left = cell.startsWith(':');
      const right = cell.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      if (left) return 'left';
      return '';
    });

    let index = start + 2;
    const rows = [];

    while (index < lines.length) {
      const line = lines[index];
      if (isBlank(line) || !line.includes('|')) break;
      if (isFence(line) || isAtxHeading(line) || isHorizontalRule(line)) break;
      rows.push(splitTableRow(line));
      index += 1;
    }

    const headerHtml = headerCells
      .map((cell, cellIndex) => `<th${alignmentStyle(alignments[cellIndex])}>${renderInline(cell)}</th>`)
      .join('');

    const bodyHtml = rows
      .map((row) => {
        const cells = headerCells.map((_, cellIndex) => row[cellIndex] ?? '');
        return `<tr>${cells
          .map((cell, cellIndex) => `<td${alignmentStyle(alignments[cellIndex])}>${renderInline(cell)}</td>`)
          .join('')}</tr>`;
      })
      .join('');

    return {
      html: `<div class="table-wrap"><table><thead><tr>${headerHtml}</tr></thead>${
        bodyHtml ? `<tbody>${bodyHtml}</tbody>` : ''
      }</table></div>`,
      next: index,
    };
  }

  function parseList(lines, start) {
    const firstMatch = lines[start].match(/^( *)([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/);
    if (!firstMatch) return { html: '', next: start + 1 };

    const baseIndent = firstMatch[1].length;
    const ordered = /^\d/.test(firstMatch[2]);
    const startNumber = ordered ? Number.parseInt(firstMatch[2], 10) : 1;
    const items = [];
    let index = start;

    while (index < lines.length) {
      if (isBlank(lines[index])) {
        let nextNonBlank = index;
        while (nextNonBlank < lines.length && isBlank(lines[nextNonBlank])) nextNonBlank += 1;

        if (nextNonBlank >= lines.length) {
          index = nextNonBlank;
          break;
        }

        const nextMatch = lines[nextNonBlank].match(/^( *)([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/);
        if (!nextMatch || nextMatch[1].length !== baseIndent || /^\d/.test(nextMatch[2]) !== ordered) {
          index = nextNonBlank;
          break;
        }

        index = nextNonBlank;
        continue;
      }

      const itemMatch = lines[index].match(/^( *)([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/);
      if (!itemMatch) break;

      const indent = itemMatch[1].length;
      const marker = itemMatch[2];
      if (indent !== baseIndent || /^\d/.test(marker) !== ordered) break;

      const contentIndent = indent + marker.length + itemMatch[3].length;
      const itemLines = [itemMatch[4]];
      index += 1;

      while (index < lines.length) {
        const current = lines[index];

        if (isBlank(current)) {
          let nextNonBlank = index;
          while (nextNonBlank < lines.length && isBlank(lines[nextNonBlank])) nextNonBlank += 1;

          if (nextNonBlank >= lines.length) {
            index = nextNonBlank;
            break;
          }

          const nextLine = lines[nextNonBlank];
          const nextIndent = leadingSpaces(nextLine);
          const nextList = nextLine.match(/^( *)([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/);

          if (nextList && nextIndent === baseIndent) {
            index = nextNonBlank;
            break;
          }

          if (nextIndent > baseIndent) {
            itemLines.push('');
            index += 1;
            continue;
          }

          index = nextNonBlank;
          break;
        }

        const currentList = current.match(/^( *)([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/);
        if (currentList) {
          const currentIndent = currentList[1].length;
          if (currentIndent <= baseIndent) break;
          const strip = Math.min(contentIndent, currentIndent);
          itemLines.push(current.slice(strip));
          index += 1;
          continue;
        }

        const currentIndent = leadingSpaces(current);
        if (currentIndent <= baseIndent) break;

        const strip = Math.min(contentIndent, currentIndent);
        itemLines.push(current.slice(strip));
        index += 1;
      }

      items.push(itemLines);
    }

    const tag = ordered ? 'ol' : 'ul';
    const startAttribute = ordered && startNumber !== 1 ? ` start="${startNumber}"` : '';

    const itemsHtml = items
      .map((itemLines) => {
        while (itemLines.length && isBlank(itemLines[0])) itemLines.shift();
        while (itemLines.length && isBlank(itemLines[itemLines.length - 1])) itemLines.pop();
        const content = itemLines.length ? parseBlocks(itemLines) : '';
        return `<li>${content}</li>`;
      })
      .join('');

    return { html: `<${tag}${startAttribute}>${itemsHtml}</${tag}>`, next: index };
  }

  function parseBlocks(lines) {
    const output = [];
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];

      if (isBlank(line)) {
        index += 1;
        continue;
      }

      const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        const fenceLength = fenceMatch[1].length;
        const info = fenceMatch[2].trim();
        const codeLines = [];

        index += 1;
        const closingFence = new RegExp(
          `^ {0,3}${escapeRegExp(marker)}{${fenceLength},}[ \\t]*$`,
        );

        while (index < lines.length) {
          if (closingFence.test(lines[index])) {
            index += 1;
            break;
          }
          codeLines.push(lines[index]);
          index += 1;
        }

        const language = info.split(/\s+/)[0].replace(/[^a-zA-Z0-9_+-]/g, '');
        const languageClass = language ? ` class="language-${escapeHtml(language)}"` : '';
        output.push(
          `<pre tabindex="0"><code${languageClass}>${escapeHtml(codeLines.join('\n'))}</code></pre>`,
        );
        continue;
      }

      const headingMatch = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const content = (headingMatch[2] || '').replace(/[ \t]+#+[ \t]*$/, '');
        output.push(`<h${level}>${renderInline(content)}</h${level}>`);
        index += 1;
        continue;
      }

      if (isHorizontalRule(line)) {
        output.push('<hr>');
        index += 1;
        continue;
      }

      if (/^ {0,3}>/.test(line)) {
        const quoteLines = [];
        while (index < lines.length && /^ {0,3}>/.test(lines[index])) {
          quoteLines.push(lines[index].replace(/^ {0,3}>[ \t]?/, ''));
          index += 1;
        }
        output.push(`<blockquote>${parseBlocks(quoteLines)}</blockquote>`);
        continue;
      }

      if (isTableStart(lines, index)) {
        const table = parseTable(lines, index);
        output.push(table.html);
        index = table.next;
        continue;
      }

      if (isListMarker(line)) {
        const list = parseList(lines, index);
        output.push(list.html);
        index = list.next;
        continue;
      }

      if (index + 1 < lines.length) {
        const underline = lines[index + 1].match(/^ {0,3}(=+|-+)[ \t]*$/);
        if (
          underline &&
          !isBlank(line) &&
          !isHorizontalRule(line) &&
          !isListMarker(line) &&
          !isAtxHeading(line) &&
          !isTableStart(lines, index)
        ) {
          const level = underline[1][0] === '=' ? 1 : 2;
          output.push(`<h${level}>${renderInline(line.trim())}</h${level}>`);
          index += 2;
          continue;
        }
      }

      const paragraphLines = [];
      while (index < lines.length && !isBlank(lines[index])) {
        if (paragraphLines.length > 0 && startsBlock(lines, index)) break;
        paragraphLines.push(lines[index]);
        index += 1;
      }
      output.push(`<p>${renderInline(paragraphLines.join('\n').trim())}</p>`);
    }

    return output.join('\n');
  }

  function renderMarkdown(source) {
    const normalized = String(source ?? '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000\u0001]/g, '');

    return parseBlocks(normalized.split('\n'));
  }

  const markdownApi = { renderMarkdown };
  if (typeof window !== 'undefined') window.MarkdownRenderer = markdownApi;
  if (typeof document === 'undefined') return;

  /* ------------------------------------------------------------------ */
  /* App                                                                 */
  /* ------------------------------------------------------------------ */

  const root = document.documentElement;
  const fileInput = document.getElementById('file-input');
  const openButton = document.getElementById('open-button');
  const themeButton = document.getElementById('theme-button');
  const printButton = document.getElementById('print-button');
  const emptyState = document.getElementById('empty-state');
  const preview = document.getElementById('preview');
  const toast = document.getElementById('toast');
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const colorSchemeQuery = window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null;

  const THEME_KEY = 'md-renderer-theme';
  let toastTimer = null;
  let hasDocument = false;

  function savedTheme() {
    try {
      const value = localStorage.getItem(THEME_KEY);
      return value === 'dark' || value === 'light' ? value : null;
    } catch (_) {
      return null;
    }
  }

  function syncThemeButton() {
    const nextTheme = root.dataset.theme === 'light' ? 'dark' : 'light';
    const label = `Switch to ${nextTheme} theme`;
    themeButton.setAttribute('aria-label', label);
    themeButton.title = label;

    if (themeColor) {
      themeColor.content = root.dataset.theme === 'light' ? '#fbfbfa' : '#0a0a0b';
    }
  }

  function setTheme(theme, persist) {
    root.dataset.theme = theme;

    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, theme);
      } catch (_) {}
    }

    syncThemeButton();
  }

  themeButton.addEventListener('click', () => {
    setTheme(root.dataset.theme === 'light' ? 'dark' : 'light', true);
  });

  if (colorSchemeQuery && typeof colorSchemeQuery.addEventListener === 'function') {
    colorSchemeQuery.addEventListener('change', (event) => {
      if (!savedTheme()) {
        setTheme(event.matches ? 'light' : 'dark', false);
      }
    });
  }

  syncThemeButton();

  function showToast(message) {
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add('is-visible');

    toastTimer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
    }, 4200);
  }

  function displayMarkdown(file, markdown) {
    const content = markdown.replace(/^\uFEFF/, '');

    if (content.trim() === '') {
      preview.innerHTML = '<p class="file-empty">This Markdown file is empty.</p>';
    } else {
      preview.innerHTML = renderMarkdown(content);
    }

    emptyState.hidden = true;
    preview.hidden = false;
    printButton.disabled = false;
    printButton.title = 'Print document';
    hasDocument = true;

    document.title = file.name;
    window.scrollTo(0, 0);
  }

  async function openFile(file) {
    if (!/\.md$/i.test(file.name)) {
      showToast('Please choose a Markdown file ending in .md.');
      return;
    }

    try {
      const markdown = await file.text();
      displayMarkdown(file, markdown);
    } catch (_) {
      showToast('Could not read that file. Please try again.');
    }
  }

  openButton.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) openFile(file);
    fileInput.value = '';
  });

  printButton.addEventListener('click', () => {
    if (hasDocument) window.print();
  });

  document.addEventListener('keydown', (event) => {
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      openButton.click();
    }
  });
})();

