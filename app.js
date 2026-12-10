(() => {
  'use strict';

  const STORAGE_KEY = 'repo_context_companion_config_v1';
  const GITHUB_API_ORIGIN = 'https://api.github.com';
  const MAX_CONCURRENT_FETCHES = 6;
  const MAX_FILE_BYTES_TO_FETCH = 1024 * 1024;
  const WARN_TOKENS_AMBER = 30000;
  const WARN_TOKENS_HIGH = 120000;
  const WARN_BYTES_AMBER = 120 * 1024;
  const WARN_BYTES_HIGH = 480 * 1024;

  const IGNORED_DIRS = new Set([
    '.git',
    '__pycache__',
    '.venv',
    'venv',
    'env',
    'node_modules',
    '.pytest_cache',
    '.mypy_cache',
    '.ruff_cache',
    'dist',
    'build',
    '.tox',
    '.eggs',
  ]);

  const BINARY_EXTENSIONS = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svgz',
    '.pdf', '.zip', '.tar', '.gz', '.7z', '.rar',
    '.sqlite', '.sqlite3', '.db',
    '.pyc', '.pyo', '.pyd', '.so', '.dll', '.exe', '.dylib', '.bin',
    '.woff', '.woff2', '.ttf', '.otf', '.eot',
    '.mp3', '.mp4', '.mov', '.wav', '.avi',
    '.xlsx', '.xls', '.docx', '.pptx', '.parquet', '.feather', '.pkl', '.pickle',
  ]);

  const PROMPT_TEMPLATES = {
    database:
      'Review how data storage, schemas, models, and operational state are structured across this repository. Identify risks around data integrity, migrations, source-of-truth boundaries (source facts vs. derived state), concurrency/scaling, and recommend concrete high-level improvements.',
    overview:
      'Review the end-to-end architecture across this repository (tree, registries, schemas, and module interfaces). Identify layer boundary leaks, tight coupling, domain-agnostic core vs. hardcoded demo assumptions, and recommend the top 3 highest-leverage structural improvements.',
    feature:
      'I am considering a new capability or improvement: [describe your idea here]. Based on the repository structure, registries, and module interfaces, where should it live, what schema/data-flow changes would be needed, and what architectural trade-offs or risks should I watch for?',
    bottleneck:
      'Analyze this architecture for unnecessary complexity, duplication, and operational bottlenecks. What can be simplified or consolidated while keeping calculations deterministic and maintainable?',
  };

  const state = {
    config: {
      owner: '',
      repo: '',
      branch: '',
      token: '',
    },
    resolvedBranch: '',
    commitSha: '',
    truncated: false,
    files: [],
    fileByPath: new Map(),
    treeRoot: null,
    expandedDirs: new Set(),
    selectedPaths: new Set(),
    blobCache: new Map(),
    searchQuery: '',
    selectedOnly: false,
    includeTree: true,
    treeMode: 'full',
    detailMode: 'outline',
    activeFocus: 'overview',
    activePreset: '',
    explorerExpanded: false,
    lastTemplateText: '',
    isBusy: false,
    modalFilePath: '',
    lastBuiltPrompt: '',
    toastTimer: null,
  };

  const dom = {
    connectionBadge: document.getElementById('connection-badge'),
    btnRefresh: document.getElementById('btn-refresh'),
    btnToggleSettings: document.getElementById('btn-toggle-settings'),
    connectionPanel: document.getElementById('connection-panel'),
    connectForm: document.getElementById('connect-form'),
    inputOwner: document.getElementById('input-owner'),
    inputRepo: document.getElementById('input-repo'),
    inputBranch: document.getElementById('input-branch'),
    inputToken: document.getElementById('input-token'),
    btnToggleToken: document.getElementById('btn-toggle-token'),
    connectionError: document.getElementById('connection-error'),
    btnConnect: document.getElementById('btn-connect'),
    btnReset: document.getElementById('btn-reset'),
    explorerWorkspace: document.getElementById('explorer-workspace'),
    truncatedWarning: document.getElementById('truncated-warning'),
    focusSummaryPill: document.getElementById('focus-summary-pill'),
    focusGrid: document.getElementById('focus-grid'),
    detailModeOutline: document.getElementById('detail-mode-outline'),
    detailModeFull: document.getElementById('detail-mode-full'),
    detailModeHint: document.getElementById('detail-mode-hint'),
    btnToggleExplorer: document.getElementById('btn-toggle-explorer'),
    explorerToggleLabel: document.getElementById('explorer-toggle-label'),
    explorerBody: document.getElementById('explorer-body'),
    repoFileCount: document.getElementById('repo-file-count'),
    presetBar: document.getElementById('preset-bar'),
    btnExpandAll: document.getElementById('btn-expand-all'),
    btnCollapseAll: document.getElementById('btn-collapse-all'),
    inputSearch: document.getElementById('input-search'),
    btnClearSearch: document.getElementById('btn-clear-search'),
    btnSelectedOnly: document.getElementById('btn-selected-only'),
    toggleIncludeTree: document.getElementById('toggle-include-tree'),
    treeModeFull: document.getElementById('tree-mode-full'),
    treeModeFiltered: document.getElementById('tree-mode-filtered'),
    treeScopeHint: document.getElementById('tree-scope-hint'),
    visibleBulkBar: document.getElementById('visible-bulk-bar'),
    visibleMatchCount: document.getElementById('visible-match-count'),
    btnSelectVisible: document.getElementById('btn-select-visible'),
    btnDeselectVisible: document.getElementById('btn-deselect-visible'),
    fileTree: document.getElementById('file-tree'),
    templateBar: document.getElementById('template-bar'),
    inputQuestion: document.getElementById('input-question'),
    btnClearQuestion: document.getElementById('btn-clear-question'),
    contextBar: document.getElementById('context-bar'),
    sizeWarning: document.getElementById('size-warning'),
    statFiles: document.getElementById('stat-files'),
    statModePill: document.getElementById('stat-mode-pill'),
    statTreePill: document.getElementById('stat-tree-pill'),
    statKb: document.getElementById('stat-kb'),
    statTokens: document.getElementById('stat-tokens'),
    statChars: document.getElementById('stat-chars'),
    btnPreviewPrompt: document.getElementById('btn-preview-prompt'),
    btnCopyContext: document.getElementById('btn-copy-context'),
    fileModal: document.getElementById('file-modal'),
    fileModalPath: document.getElementById('file-modal-path'),
    fileModalMeta: document.getElementById('file-modal-meta'),
    btnModalToggleSelect: document.getElementById('btn-modal-toggle-select'),
    fileModalContent: document.getElementById('file-modal-content'),
    copyModal: document.getElementById('copy-modal'),
    copyModalMeta: document.getElementById('copy-modal-meta'),
    copyModalNotice: document.getElementById('copy-modal-notice'),
    btnCopyModalNow: document.getElementById('btn-copy-modal-now'),
    copyModalTextarea: document.getElementById('copy-modal-textarea'),
    toast: document.getElementById('toast'),
  };

  /* -------------------- Utilities -------------------- */

  function showToast(message) {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    dom.toast.textContent = message;
    dom.toast.classList.remove('hidden');
    state.toastTimer = setTimeout(() => {
      dom.toast.classList.add('hidden');
      state.toastTimer = null;
    }, 2800);
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatNumber(n) {
    return n.toLocaleString('en-US');
  }

  function formatTokensCompact(tokens) {
    if (tokens >= 1000) {
      return `~${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}k tokens`;
    }
    return `~${tokens} tokens`;
  }

  function getFileExtension(path) {
    const base = path.split('/').pop() || '';
    const idx = base.lastIndexOf('.');
    return idx >= 0 ? base.slice(idx).toLowerCase() : '';
  }

  function isInIgnoredDir(path) {
    const parts = path.split('/');
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (IGNORED_DIRS.has(parts[i])) {
        return true;
      }
    }
    return false;
  }

  function isBinaryExtension(path) {
    return BINARY_EXTENSIONS.has(getFileExtension(path));
  }

  function isTestPath(path) {
    return (
      /(^|\/)(tests?|__tests__|spec|specs)\//i.test(path) ||
      /(^|\/)(test_[^/]+|[^/]+_test|[^/]+\.test|[^/]+\.spec)\.[^.]+$/i.test(path)
    );
  }

  function validateSlug(value, label) {
    if (!value || !/^[A-Za-z0-9._-]+$/.test(value)) {
      throw new Error(`Invalid ${label}. Use only letters, numbers, ".", "_", or "-".`);
    }
  }

  function decodeBase64Utf8(base64Input) {
    const cleaned = String(base64Input || '').replace(/\s+/g, '');
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const sample = text.slice(0, 8192);
    const hasNullByte = sample.includes('\u0000');
    return { text, hasNullByte, byteLength: bytes.length };
  }

  /* -------------------- Storage (Device-Only) -------------------- */

  function readStoredConfig() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return {
        owner: typeof parsed.owner === 'string' ? parsed.owner : '',
        repo: typeof parsed.repo === 'string' ? parsed.repo : '',
        branch: typeof parsed.branch === 'string' ? parsed.branch : '',
        token: typeof parsed.token === 'string' ? parsed.token : '',
      };
    } catch {
      return null;
    }
  }

  function saveStoredConfig(cfg) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // Ignore storage quota / private mode restrictions gracefully
    }
  }

  function clearStoredConfig() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  /* -------------------- Strict Read-Only GitHub API -------------------- */

  async function githubGet(endpointPath, token) {
    if (!endpointPath.startsWith('/')) {
      throw new Error('Invalid GitHub API endpoint.');
    }
    const url = new URL(endpointPath, GITHUB_API_ORIGIN);
    if (url.origin !== GITHUB_API_ORIGIN) {
      throw new Error('Blocked request outside api.github.com.');
    }

    let response;
    try {
      response = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      throw new Error('Network error reaching api.github.com. Check your connection.');
    }

    if (!response.ok) {
      let apiMsg = '';
      try {
        const body = await response.json();
        if (body && typeof body.message === 'string') {
          apiMsg = body.message;
        }
      } catch {
        // Ignore JSON parse failure
      }

      if (response.status === 401) {
        throw new Error('Authentication failed (401). Check your Fine-Grained PAT.');
      }
      if (response.status === 403) {
        const remaining = response.headers.get('x-ratelimit-remaining');
        if (remaining === '0') {
          throw new Error('GitHub API rate limit exceeded (403). Try again later.');
        }
        throw new Error(
          apiMsg
            ? `Access denied (403): ${apiMsg}`
            : 'Access denied (403). Ensure your PAT has Contents: Read-only for this repository.'
        );
      }
      if (response.status === 404) {
        throw new Error(
          'Repository, branch, or object not found (404). Verify owner, repo, branch, and token access.'
        );
      }
      throw new Error(apiMsg ? `GitHub API error (${response.status}): ${apiMsg}` : `GitHub API error (${response.status}).`);
    }

    return response.json();
  }

  async function loadRepositoryTree(owner, repo, branchInput, token) {
    validateSlug(owner, 'owner');
    validateSlug(repo, 'repository');
    if (!token) {
      throw new Error('A Fine-Grained Personal Access Token is required.');
    }

    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);

    const repoData = await githubGet(`/repos/${encodedOwner}/${encodedRepo}`, token);
    const targetBranch = branchInput || repoData.default_branch;
    if (!targetBranch) {
      throw new Error('Could not determine repository branch.');
    }

    const branchData = await githubGet(
      `/repos/${encodedOwner}/${encodedRepo}/branches/${encodeURIComponent(targetBranch)}`,
      token
    );

    const commitSha = branchData?.commit?.sha || '';
    const treeSha = branchData?.commit?.commit?.tree?.sha || commitSha;
    if (!treeSha) {
      throw new Error('Could not resolve Git tree SHA for branch.');
    }

    const treeData = await githubGet(
      `/repos/${encodedOwner}/${encodedRepo}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`,
      token
    );

    const rawItems = Array.isArray(treeData.tree) ? treeData.tree : [];
    const files = rawItems
      .filter((item) => item && item.type === 'blob' && typeof item.path === 'string')
      .map((item) => {
        const parts = item.path.split('/');
        const name = parts[parts.length - 1] || item.path;
        const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
        return {
          path: item.path,
          name,
          dir,
          sha: item.sha,
          size: typeof item.size === 'number' ? item.size : 0,
          isBinary: isBinaryExtension(item.path),
          isIgnored: isInIgnoredDir(item.path),
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));

    return {
      resolvedBranch: targetBranch,
      commitSha,
      truncated: Boolean(treeData.truncated),
      files,
    };
  }

  async function fetchBlobText(file) {
    if (!file || !/^[a-f0-9]{40}$/i.test(file.sha)) {
      throw new Error(`Invalid blob SHA for ${file ? file.path : 'unknown file'}.`);
    }

    if (state.blobCache.has(file.sha)) {
      return state.blobCache.get(file.sha);
    }

    if (file.isBinary) {
      const binaryResult = { text: '', isBinary: true, skippedReason: 'Binary file extension' };
      state.blobCache.set(file.sha, binaryResult);
      return binaryResult;
    }

    if (file.size > MAX_FILE_BYTES_TO_FETCH) {
      const oversizedResult = {
        text: '',
        isBinary: false,
        skippedReason: `File exceeds ${formatBytes(MAX_FILE_BYTES_TO_FETCH)} cap (${formatBytes(file.size)})`,
      };
      state.blobCache.set(file.sha, oversizedResult);
      return oversizedResult;
    }

    const encodedOwner = encodeURIComponent(state.config.owner);
    const encodedRepo = encodeURIComponent(state.config.repo);
    const data = await githubGet(`/repos/${encodedOwner}/${encodedRepo}/git/blobs/${file.sha}`, state.config.token);

    if (data.encoding !== 'base64' || typeof data.content !== 'string') {
      const unsupported = { text: '', isBinary: true, skippedReason: 'Unsupported blob encoding' };
      state.blobCache.set(file.sha, unsupported);
      return unsupported;
    }

    const decoded = decodeBase64Utf8(data.content);
    if (decoded.hasNullByte) {
      file.isBinary = true;
      const binDetected = { text: '', isBinary: true, skippedReason: 'Binary content detected' };
      state.blobCache.set(file.sha, binDetected);
      return binDetected;
    }

    const result = {
      text: decoded.text,
      isBinary: false,
      skippedReason: '',
      byteLength: decoded.byteLength,
    };
    state.blobCache.set(file.sha, result);
    return result;
  }

  /* -------------------- Tree Construction & Presets -------------------- */

  function buildTreeHierarchy(files) {
    const root = {
      name: '',
      path: '',
      dirs: new Map(),
      files: [],
      allFilePaths: [],
    };

    for (const file of files) {
      root.allFilePaths.push(file.path);
      const parts = file.path.split('/');
      let node = root;
      for (let i = 0; i < parts.length - 1; i += 1) {
        const dirName = parts[i];
        const dirPath = node.path ? `${node.path}/${dirName}` : dirName;
        if (!node.dirs.has(dirName)) {
          node.dirs.set(dirName, {
            name: dirName,
            path: dirPath,
            dirs: new Map(),
            files: [],
            allFilePaths: [],
          });
        }
        node = node.dirs.get(dirName);
        node.allFilePaths.push(file.path);
      }
      node.files.push(file);
    }

    return root;
  }

  function sortDirNodes(dirsMap) {
    return Array.from(dirsMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  function buildAsciiTree(filePaths) {
    if (!filePaths.length) {
      return '(no files)';
    }

    const root = { dirs: new Map(), files: [] };
    for (const path of filePaths) {
      const parts = path.split('/');
      let cursor = root;
      for (let i = 0; i < parts.length - 1; i += 1) {
        const segment = parts[i];
        if (!cursor.dirs.has(segment)) {
          cursor.dirs.set(segment, { dirs: new Map(), files: [] });
        }
        cursor = cursor.dirs.get(segment);
      }
      cursor.files.push(parts[parts.length - 1]);
    }

    const lines = ['.'];

    function walk(node, prefix) {
      const dirEntries = Array.from(node.dirs.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      const fileEntries = node.files.slice().sort((a, b) => a.localeCompare(b));
      const total = dirEntries.length + fileEntries.length;

      dirEntries.forEach(([dirName, childNode], idx) => {
        const isLast = idx === total - 1;
        lines.push(`${prefix}${isLast ? '└── ' : '├── '}${dirName}/`);
        walk(childNode, `${prefix}${isLast ? '    ' : '│   '}`);
      });

      fileEntries.forEach((fileName, idx) => {
        const overallIdx = dirEntries.length + idx;
        const isLast = overallIdx === total - 1;
        lines.push(`${prefix}${isLast ? '└── ' : '├── '}${fileName}`);
      });
    }

    walk(root, '');
    return lines.join('\n');
  }

  function getFilteredFiles() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.files.filter((file) => {
      if (state.selectedOnly && !state.selectedPaths.has(file.path)) {
        return false;
      }
      if (q && !file.path.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }

  function getTreePathsForPrompt() {
    if (state.treeMode === 'filtered') {
      return getFilteredFiles()
        .filter((file) => !file.isIgnored)
        .map((file) => file.path);
    }
    return state.files
      .filter((file) => !file.isIgnored)
      .map((file) => file.path);
  }

  function isNonCoreNoise(path) {
    return (
      isInIgnoredDir(path) ||
      isTestPath(path) ||
      /(^|\/)(archive|archives|backup|backups|verification_reports|snapshots?)\//i.test(path)
    );
  }

  function extractPythonOutline(text) {
    if (!text) return { text: '', outlined: false };
    const lines = text.split(/\r?\n/);
    if (lines.length <= 60 || text.length <= 2048) {
      return { text, outlined: false };
    }

    const out = [];
    let i = 0;
    let decoratorBuffer = [];
    let currentClassIndent = -1;
    let classFieldCount = 0;

    function readTripleDocstring(startIdx, maxKeepLines) {
      const firstTrim = lines[startIdx].trim();
      const quote = firstTrim.startsWith('"""') ? '"""' : firstTrim.startsWith("'''") ? "'''" : '';
      if (!quote) return null;

      const block = [];
      const afterOpen = firstTrim.slice(3);
      if (afterOpen.includes(quote)) {
        block.push(lines[startIdx]);
        return { lines: block, nextIdx: startIdx + 1 };
      }

      block.push(lines[startIdx]);
      let j = startIdx + 1;
      while (j < lines.length && j - startIdx < 40) {
        if (block.length < maxKeepLines) {
          block.push(lines[j]);
        }
        if (lines[j].includes(quote)) {
          if (block.length >= maxKeepLines && lines[j].trim() !== quote) {
            block.push(`    ${quote}`);
          }
          return { lines: block, nextIdx: j + 1 };
        }
        j += 1;
      }
      return { lines: block, nextIdx: j };
    }

    // Preserve module-level docstring at top of file
    while (i < lines.length && (lines[i].trim() === '' || lines[i].trim().startsWith('#'))) {
      i += 1;
    }
    if (i < lines.length && (lines[i].trim().startsWith('"""') || lines[i].trim().startsWith("'''"))) {
      const doc = readTripleDocstring(i, 8);
      if (doc) {
        out.push(...doc.lines);
        i = doc.nextIdx;
      }
    } else {
      i = 0;
    }

    while (i < lines.length) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      const indent = rawLine.length - rawLine.trimStart().length;

      if (trimmed === '' || trimmed.startsWith('#')) {
        i += 1;
        continue;
      }

      if (currentClassIndent >= 0 && indent <= currentClassIndent && !trimmed.startsWith('@')) {
        currentClassIndent = -1;
        classFieldCount = 0;
      }

      // Top-level imports (including multi-line parenthesized blocks)
      if (indent === 0 && /^(import |from )/.test(trimmed)) {
        decoratorBuffer = [];
        out.push(rawLine);
        if (trimmed.includes('(') && !trimmed.includes(')')) {
          let j = i + 1;
          while (j < lines.length && j - i < 12) {
            out.push(lines[j]);
            if (lines[j].includes(')')) {
              j += 1;
              break;
            }
            j += 1;
          }
          i = j;
          continue;
        }
        i += 1;
        continue;
      }

      // Decorators at module or class-member indentation
      if (indent <= 4 && trimmed.startsWith('@')) {
        let decLines = [rawLine];
        if (trimmed.includes('(') && !trimmed.includes(')')) {
          let j = i + 1;
          while (j < lines.length && j - i < 4) {
            decLines.push(lines[j]);
            if (lines[j].includes(')')) {
              j += 1;
              break;
            }
            j += 1;
          }
          i = j;
        } else {
          i += 1;
        }
        decoratorBuffer.push(...decLines);
        continue;
      }

      // Class definitions
      if (indent <= 4 && /^class\s+[A-Za-z_][A-Za-z0-9_]*/.test(trimmed)) {
        if (out.length > 0) out.push('');
        out.push(...decoratorBuffer);
        decoratorBuffer = [];
        out.push(rawLine);
        currentClassIndent = indent;
        classFieldCount = 0;
        i += 1;
        if (i < lines.length && (lines[i].trim().startsWith('"""') || lines[i].trim().startsWith("'''"))) {
          const doc = readTripleDocstring(i, 3);
          if (doc) {
            out.push(...doc.lines);
            i = doc.nextIdx;
          }
        }
        continue;
      }

      // Typed class fields (Pydantic BaseModel, dataclasses, TypedDict, SQLModel)
      if (
        currentClassIndent >= 0 &&
        indent > currentClassIndent &&
        indent <= currentClassIndent + 4 &&
        /^[A-Za-z_][A-Za-z0-9_]*\s*:\s*[^=]/.test(trimmed) &&
        !trimmed.startsWith('return ')
      ) {
        if (classFieldCount < 30) {
          out.push(rawLine.length > 120 ? `${rawLine.slice(0, 117)}...` : rawLine);
          classFieldCount += 1;
        }
        i += 1;
        continue;
      }

      // Function / method definitions (including multi-line signatures)
      if (indent <= 4 && /^(async\s+)?def\s+[A-Za-z_][A-Za-z0-9_]*/.test(trimmed)) {
        if (indent === 0 && out.length > 0) out.push('');
        out.push(...decoratorBuffer);
        decoratorBuffer = [];
        out.push(rawLine);

        let j = i + 1;
        if (!trimmed.endsWith(':')) {
          while (j < lines.length && j - i < 8) {
            out.push(lines[j]);
            if (lines[j].trim().endsWith(':')) {
              j += 1;
              break;
            }
            j += 1;
          }
        }

        if (j < lines.length && (lines[j].trim().startsWith('"""') || lines[j].trim().startsWith("'''"))) {
          const doc = readTripleDocstring(j, 2);
          if (doc) {
            out.push(...doc.lines);
            j = doc.nextIdx;
          }
        }
        i = j;
        continue;
      }

      // Top-level ALL_CAPS constants
      if (indent === 0 && /^[A-Z][A-Z0-9_]{2,}\s*[:=]/.test(trimmed)) {
        decoratorBuffer = [];
        out.push(rawLine.length > 120 ? `${rawLine.slice(0, 117)}...` : rawLine);
        i += 1;
        continue;
      }

      decoratorBuffer = [];
      i += 1;
    }

    if (out.length < 3) {
      return { text, outlined: false };
    }
    return { text: out.join('\n'), outlined: true };
  }

  function extractMarkdownOutline(text) {
    if (!text || text.length <= 6000) {
      return { text, outlined: false };
    }
    const lines = text.split(/\r?\n/);
    const out = [];
    let bodyCountAfterHeading = 0;

    for (const line of lines) {
      const trimmed = line.trim();
      if (/^#{1,3}\s+/.test(trimmed)) {
        if (out.length > 0) out.push('');
        out.push(line);
        bodyCountAfterHeading = 0;
      } else if (trimmed && bodyCountAfterHeading < 2 && out.length > 0) {
        out.push(line.length > 160 ? `${line.slice(0, 157)}...` : line);
        bodyCountAfterHeading += 1;
      }
    }

    if (out.length < 3) {
      return { text, outlined: false };
    }
    return { text: out.join('\n'), outlined: true };
  }

  function formatFileForPrompt(file, rawText) {
    if (state.detailMode !== 'outline') {
      return { text: rawText, outlined: false };
    }
    if (/\.py$/i.test(file.path)) {
      return extractPythonOutline(rawText);
    }
    if (/\.md$/i.test(file.path)) {
      return extractMarkdownOutline(rawText);
    }
    return { text: rawText, outlined: false };
  }

  function updateFocusCardsUI() {
    if (!dom.focusGrid) return;
    const cards = dom.focusGrid.querySelectorAll('.focus-card');
    cards.forEach((card) => {
      card.classList.toggle('focus-card-active', card.dataset.focus === state.activeFocus);
    });
  }

  function updateDetailModeUI() {
    const isOutline = state.detailMode === 'outline';
    dom.detailModeOutline.classList.toggle('active', isOutline);
    dom.detailModeFull.classList.toggle('active', !isOutline);
    dom.detailModeHint.textContent = isOutline
      ? 'Python files summarized to imports, models, routes & signatures (~85% smaller). YAML & SQL stay full.'
      : 'Full raw content of every selected file will be copied.';
  }

  function setDetailMode(mode) {
    if (mode !== 'outline' && mode !== 'full') return;
    state.detailMode = mode;
    updateDetailModeUI();
    updateContextStats();
  }

  function setExplorerExpanded(expanded) {
    state.explorerExpanded = expanded;
    dom.explorerBody.classList.toggle('hidden', !expanded);
    dom.btnToggleExplorer.setAttribute('aria-expanded', String(expanded));
    dom.explorerToggleLabel.textContent = expanded ? 'Hide Files ▴' : 'Customize Files ▾';
    if (expanded) {
      renderExplorer();
    }
  }

  function maybeApplyFocusTemplate(templateKey) {
    const templateText = PROMPT_TEMPLATES[templateKey];
    if (!templateText) return;
    const current = dom.inputQuestion.value.trim();
    if (!current || current === state.lastTemplateText) {
      dom.inputQuestion.value = templateText;
      state.lastTemplateText = templateText;
    }
  }

  function applyFocus(focusKey, options = {}) {
    const silent = Boolean(options.silent);
    const profiles = {
      overview: {
        matcher: (file) =>
          !file.isBinary &&
          !isNonCoreNoise(file.path) &&
          /\.(py|ya?ml|sql)$/i.test(file.path),
        detailMode: 'outline',
        templateKey: 'overview',
      },
      database: {
        matcher: (file) =>
          !file.isBinary &&
          !isNonCoreNoise(file.path) &&
          (/\.sql$/i.test(file.path) ||
            (/\.(py|ya?ml)$/i.test(file.path) &&
              /(db|database|sqlite|schema|model|store|storage|state|repo|repository|memory|migrat|persist|ledger|event)/i.test(
                file.path
              ))),
        fallbackMatcher: (file) =>
          !file.isBinary && !isNonCoreNoise(file.path) && /\.(ya?ml|sql)$/i.test(file.path),
        detailMode: 'full',
        templateKey: 'database',
      },
      workflows: {
        matcher: (file) =>
          !file.isBinary &&
          !isNonCoreNoise(file.path) &&
          (/\.ya?ml$/i.test(file.path) ||
            (/\.py$/i.test(file.path) &&
              /(service|workflow|decision|router|route|api|endpoint|handler|pipeline|engine|orchestrat|ingest|interpret|main|app)/i.test(
                file.path
              ))),
        fallbackMatcher: (file) =>
          !file.isBinary && !isNonCoreNoise(file.path) && /\.(py|ya?ml)$/i.test(file.path),
        detailMode: 'outline',
        templateKey: 'overview',
      },
      feature: {
        matcher: (file) =>
          !file.isBinary &&
          !isNonCoreNoise(file.path) &&
          /\.(py|ya?ml|sql)$/i.test(file.path),
        detailMode: 'outline',
        templateKey: 'feature',
      },
    };

    const profile = profiles[focusKey];
    if (!profile) return;

    state.activeFocus = focusKey;
    state.activePreset = '';
    state.selectedPaths.clear();

    let rawBytes = 0;
    for (const file of state.files) {
      if (profile.matcher(file)) {
        state.selectedPaths.add(file.path);
        rawBytes += file.size;
      }
    }

    if (state.selectedPaths.size === 0 && profile.fallbackMatcher) {
      for (const file of state.files) {
        if (profile.fallbackMatcher(file)) {
          state.selectedPaths.add(file.path);
          rawBytes += file.size;
        }
      }
    }

    state.includeTree = true;
    state.treeMode = 'full';
    dom.toggleIncludeTree.checked = true;
    dom.treeModeFull.disabled = false;
    dom.treeModeFiltered.disabled = false;
    dom.treeModeFull.classList.add('active');
    dom.treeModeFiltered.classList.remove('active');

    let chosenDetailMode = profile.detailMode;
    if (chosenDetailMode === 'full' && rawBytes > 160 * 1024) {
      chosenDetailMode = 'outline';
    }
    state.detailMode = chosenDetailMode;

    maybeApplyFocusTemplate(profile.templateKey);
    updateFocusCardsUI();
    updateDetailModeUI();
    updatePresetChipsUI();
    if (state.explorerExpanded) {
      renderExplorer();
    }
    updateContextStats();

    if (!silent) {
      showToast(`Focus ready: ${state.selectedPaths.size} files (${chosenDetailMode}).`);
    }
  }

  function applyPreset(presetName) {
    state.activePreset = presetName;
    state.activeFocus = '';
    updateFocusCardsUI();

    if (presetName === 'clear') {
      state.selectedPaths.clear();
      updatePresetChipsUI();
      renderExplorer();
      updateContextStats();
      showToast('Selection cleared.');
      return;
    }

    const matchers = {
      'full-backbone': (file) =>
        !file.isBinary &&
        !file.isIgnored &&
        !isTestPath(file.path) &&
        /\.(py|ya?ml|sql)$/i.test(file.path),
      'yaml-registries': (file) =>
        !file.isBinary && !file.isIgnored && /\.ya?ml$/i.test(file.path),
      'python-modules': (file) =>
        !file.isBinary && !file.isIgnored && /\.py$/i.test(file.path),
      'sqlite-schemas': (file) =>
        !file.isBinary &&
        !file.isIgnored &&
        !isTestPath(file.path) &&
        (/\.sql$/i.test(file.path) ||
          (/\.py$/i.test(file.path) && /(^|\/|_)schema/i.test(file.path))),
    };

    const matcher = matchers[presetName];
    if (!matcher) return;

    state.selectedPaths.clear();
    let count = 0;
    for (const file of state.files) {
      if (matcher(file)) {
        state.selectedPaths.add(file.path);
        count += 1;
      }
    }

    updatePresetChipsUI();
    renderExplorer();
    updateContextStats();
    showToast(`Selected ${count} file${count === 1 ? '' : 's'}.`);
  }

  /* -------------------- Context Size Estimator & Prompt Builder -------------------- */

  function estimateFileContributionBytes(file) {
    const cached = state.blobCache.get(file.sha);
    if (cached && !cached.skippedReason) {
      if (state.detailMode === 'outline') {
        return formatFileForPrompt(file, cached.text).text.length;
      }
      return cached.byteLength || cached.text.length;
    }

    if (state.detailMode === 'outline') {
      if (/\.py$/i.test(file.path)) {
        if (file.size <= 2048) return file.size;
        return Math.min(file.size, Math.max(280, Math.round(file.size * 0.16)));
      }
      if (/\.md$/i.test(file.path) && file.size > 6000) {
        return Math.min(file.size, 2500);
      }
    }
    return file.size;
  }

  function computeEstimatedMetrics() {
    const selectedFiles = getSelectedFilesSorted();
    let fileBytes = 0;
    let fileHeaderChars = 0;

    for (const file of selectedFiles) {
      fileBytes += estimateFileContributionBytes(file);
      fileHeaderChars += `=== FILE (OUTLINE): ${file.path} ===\n\n\n`.length;
    }

    let treeChars = 0;
    let treePathCount = 0;
    if (state.includeTree && state.files.length > 0) {
      const treePaths = getTreePathsForPrompt();
      treePathCount = treePaths.length;
      if (treePaths.length > 0) {
        treeChars = '=== REPOSITORY TREE ===\n\n\n'.length + buildAsciiTree(treePaths).length;
      }
    }

    const questionText = dom.inputQuestion.value.trim();
    const questionChars = questionText
      ? '=== QUESTION ===\n'.length + questionText.length + 2
      : 0;

    const totalBytes = fileBytes + treeChars + questionChars;
    const totalChars = fileBytes + fileHeaderChars + treeChars + questionChars;
    const estTokens = Math.ceil(totalChars / 4);

    return {
      fileCount: selectedFiles.length,
      treePathCount,
      totalBytes,
      totalChars,
      estTokens,
    };
  }

  function updateContextStats() {
    const metrics = computeEstimatedMetrics();
    const modeLabel = state.detailMode === 'outline' ? 'Outline' : 'Full';

    dom.statFiles.textContent = `${metrics.fileCount} file${metrics.fileCount === 1 ? '' : 's'}`;
    dom.statModePill.textContent = modeLabel;
    dom.focusSummaryPill.textContent = `${metrics.fileCount} file${metrics.fileCount === 1 ? '' : 's'} · ${modeLabel}`;
    dom.statTreePill.classList.toggle('hidden', !state.includeTree);
    dom.statKb.textContent = `${(metrics.totalBytes / 1024).toFixed(1)} KB`;
    dom.statTokens.textContent = formatTokensCompact(metrics.estTokens);
    dom.statChars.textContent = `(${formatNumber(metrics.totalChars)} chars)`;

    const hasContent =
      metrics.fileCount > 0 || state.includeTree || dom.inputQuestion.value.trim().length > 0;
    dom.btnCopyContext.disabled = state.isBusy || !hasContent;
    dom.btnPreviewPrompt.disabled = state.isBusy || !hasContent;

    dom.sizeWarning.classList.remove('hidden', 'size-warning-amber', 'size-warning-high');
    if (metrics.estTokens >= WARN_TOKENS_HIGH || metrics.totalBytes >= WARN_BYTES_HIGH) {
      dom.sizeWarning.textContent =
        'Very large selection (~120k+ tokens). Try High-Level Outline mode or a narrower Focus card.';
      dom.sizeWarning.classList.add('size-warning-high');
    } else if (metrics.estTokens >= WARN_TOKENS_AMBER || metrics.totalBytes >= WARN_BYTES_AMBER) {
      dom.sizeWarning.textContent =
        'Large context (~30k+ tokens). May feel slower when pasting on mobile.';
      dom.sizeWarning.classList.add('size-warning-amber');
    } else {
      dom.sizeWarning.classList.add('hidden');
      dom.sizeWarning.textContent = '';
    }

    updateTreeScopeHint(metrics.treePathCount);
  }

  function updateTreeScopeHint(treePathCount) {
    if (!state.includeTree) {
      dom.treeScopeHint.textContent = 'Repository tree excluded from copied prompt.';
      return;
    }
    const label = state.treeMode === 'filtered' ? 'Filtered tree' : 'Full non-ignored tree';
    dom.treeScopeHint.textContent = `${label}: ${formatNumber(treePathCount)} paths will be included.`;
  }

  function getSelectedFilesSorted() {
    const selected = [];
    for (const path of state.selectedPaths) {
      const file = state.fileByPath.get(path);
      if (file) selected.push(file);
    }
    selected.sort((a, b) => a.path.localeCompare(b.path));
    return selected;
  }

  async function fetchSelectedFilesWithConcurrency(files, onProgress) {
    const results = new Array(files.length);
    let nextIndex = 0;
    let completed = 0;

    async function worker() {
      while (nextIndex < files.length) {
        const idx = nextIndex;
        nextIndex += 1;
        const file = files[idx];
        try {
          const blob = await fetchBlobText(file);
          results[idx] = { file, blob, error: '' };
        } catch (err) {
          results[idx] = {
            file,
            blob: null,
            error: err instanceof Error ? err.message : 'Failed to fetch file',
          };
        }
        completed += 1;
        if (onProgress) {
          onProgress(completed, files.length);
        }
      }
    }

    const workerCount = Math.min(MAX_CONCURRENT_FETCHES, files.length);
    const workers = [];
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(worker());
    }
    await Promise.all(workers);
    return results;
  }

  function assemblePrompt(fetchedResults) {
    const fileSections = [];
    let skippedCount = 0;
    let outlinedCount = 0;

    for (const item of fetchedResults) {
      const { file, blob, error } = item;
      if (error) {
        skippedCount += 1;
        fileSections.push(`=== FILE: ${file.path} ===\n[Skipped: ${error}]`);
      } else if (blob && blob.skippedReason) {
        skippedCount += 1;
        fileSections.push(`=== FILE: ${file.path} ===\n[Skipped: ${blob.skippedReason}]`);
      } else {
        const rawText = blob ? blob.text : '';
        const formatted = formatFileForPrompt(file, rawText);
        if (formatted.outlined) {
          outlinedCount += 1;
          fileSections.push(`=== FILE (OUTLINE): ${file.path} ===\n${formatted.text}`);
        } else {
          fileSections.push(`=== FILE: ${file.path} ===\n${formatted.text}`);
        }
      }
    }

    const sections = [];
    if (outlinedCount > 0) {
      sections.push(
        '[Context Mode: High-Level Outline — Python modules are summarized to imports, data models, route decorators, class/function signatures, and docstrings; YAML/SQL files are shown in full.]'
      );
    }

    if (state.includeTree) {
      const treePaths = getTreePathsForPrompt();
      sections.push(`=== REPOSITORY TREE ===\n${buildAsciiTree(treePaths)}`);
    }

    sections.push(...fileSections);

    const question = dom.inputQuestion.value.trim();
    if (question) {
      sections.push(`=== QUESTION ===\n${question}`);
    }

    const promptText = sections.join('\n\n');
    return { promptText, skippedCount };
  }

  async function buildPromptPayload(progressLabelPrefix) {
    const selectedFiles = getSelectedFilesSorted();
    let fetchedResults = [];

    if (selectedFiles.length > 0) {
      fetchedResults = await fetchSelectedFilesWithConcurrency(selectedFiles, (done, total) => {
        dom.btnCopyContext.textContent = `${progressLabelPrefix} (${done}/${total})...`;
      });
    }

    const { promptText, skippedCount } = assemblePrompt(fetchedResults);
    state.lastBuiltPrompt = promptText;
    return {
      promptText,
      skippedCount,
      fileCount: selectedFiles.length,
    };
  }

  /* -------------------- iOS-Safe Clipboard Flow -------------------- */

  function copyWithTextareaFallback(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'sr-only';
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);

    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }

  async function writeTextToClipboardDirect(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback
      }
    }
    return copyWithTextareaFallback(text);
  }

  function openCopyModal(payload, noticeMessage) {
    const exactBytes = new TextEncoder().encode(payload.promptText).length;
    const estTokens = Math.ceil(payload.promptText.length / 4);
    const skipPart = payload.skippedCount > 0 ? ` · ${payload.skippedCount} skipped` : '';
    dom.copyModalMeta.textContent =
      `${payload.fileCount} files${skipPart} · ${(exactBytes / 1024).toFixed(1)} KB · ${formatTokensCompact(estTokens)}`;

    if (noticeMessage) {
      dom.copyModalNotice.textContent = noticeMessage;
      dom.copyModalNotice.classList.remove('hidden');
    } else {
      dom.copyModalNotice.textContent = '';
      dom.copyModalNotice.classList.add('hidden');
    }

    dom.copyModalTextarea.value = payload.promptText;
    dom.copyModal.classList.remove('hidden');
  }

  async function handleCopyContext() {
    if (state.isBusy) return;
    setBusy(true, 'Copying...');

    let resolvedPayload = null;
    try {
      const payloadPromise = buildPromptPayload('Fetching');

      // Invoke ClipboardItem synchronously in the tap handler so iOS Safari preserves gesture permission
      if (
        navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' &&
        typeof window.ClipboardItem === 'function'
      ) {
        try {
          const item = new window.ClipboardItem({
            'text/plain': payloadPromise.then((res) => {
              resolvedPayload = res;
              return new Blob([res.promptText], { type: 'text/plain' });
            }),
          });
          await navigator.clipboard.write([item]);
          if (!resolvedPayload) {
            resolvedPayload = await payloadPromise;
          }
          const tokensLabel = formatTokensCompact(Math.ceil(resolvedPayload.promptText.length / 4));
          showToast(`Copied ${resolvedPayload.fileCount} files (${tokensLabel}) to clipboard.`);
          updateContextStats();
          return;
        } catch {
          // Fall through to direct writeText or 1-tap modal fallback
        }
      }

      const payload = resolvedPayload || (await payloadPromise);
      const copied = await writeTextToClipboardDirect(payload.promptText);
      if (copied) {
        const tokensLabel = formatTokensCompact(Math.ceil(payload.promptText.length / 4));
        showToast(`Copied ${payload.fileCount} files (${tokensLabel}) to clipboard.`);
      } else {
        openCopyModal(
          payload,
          'Files are loaded. Tap the button below so iOS Safari allows immediate clipboard access.'
        );
      }
      updateContextStats();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to build context.');
    } finally {
      setBusy(false);
    }
  }

  async function handlePreviewPrompt() {
    if (state.isBusy) return;
    setBusy(true, 'Loading...');
    try {
      const payload = await buildPromptPayload('Loading');
      updateContextStats();
      openCopyModal(payload, '');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load prompt preview.');
    } finally {
      setBusy(false);
    }
  }

  /* -------------------- XSS-Safe DOM Rendering -------------------- */

  function updatePresetChipsUI() {
    const buttons = dom.presetBar.querySelectorAll('.chip-preset');
    buttons.forEach((btn) => {
      const isActive = btn.dataset.preset === state.activePreset;
      btn.classList.toggle('chip-active', isActive);
    });
  }

  function createFileRowElement(file, showDirectorySubtitle) {
    const row = document.createElement('div');
    row.className = 'tree-row';
    if (file.isIgnored) {
      row.classList.add('tree-row-ignored');
    }
    row.setAttribute('role', 'treeitem');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'tree-check';
    checkbox.checked = state.selectedPaths.has(file.path);
    checkbox.setAttribute('aria-label', `Select ${file.path}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        state.selectedPaths.add(file.path);
      } else {
        state.selectedPaths.delete(file.path);
      }
      state.activePreset = '';
      state.activeFocus = '';
      updateFocusCardsUI();
      updatePresetChipsUI();
      if (state.selectedOnly && !checkbox.checked) {
        renderExplorer();
      } else if (!state.searchQuery.trim() && !state.selectedOnly) {
        syncFolderCheckboxes();
      }
      updateContextStats();
    });

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'file-open-btn';
    openBtn.addEventListener('click', () => {
      openFileModal(file);
    });

    const nameSpan = document.createElement('span');
    nameSpan.className = 'file-name';
    nameSpan.textContent = file.name;
    openBtn.appendChild(nameSpan);

    if (showDirectorySubtitle && file.dir) {
      const dirSpan = document.createElement('span');
      dirSpan.className = 'file-dir';
      dirSpan.textContent = file.dir;
      openBtn.appendChild(dirSpan);
    }

    const rightMeta = document.createElement('div');
    rightMeta.className = 'file-meta-right';
    if (file.isBinary) {
      const binBadge = document.createElement('span');
      binBadge.className = 'badge-binary';
      binBadge.textContent = 'BIN';
      rightMeta.appendChild(binBadge);
    }
    const sizeSpan = document.createElement('span');
    sizeSpan.textContent = formatBytes(file.size);
    rightMeta.appendChild(sizeSpan);

    row.appendChild(checkbox);
    row.appendChild(openBtn);
    row.appendChild(rightMeta);
    return row;
  }

  function getSelectablePathsInDir(dirNode) {
    return dirNode.allFilePaths.filter((path) => {
      const f = state.fileByPath.get(path);
      return f && !f.isBinary && !f.isIgnored;
    });
  }

  function computeFolderSelectionState(dirNode) {
    const selectable = getSelectablePathsInDir(dirNode);
    const pathsToCount = selectable.length > 0 ? selectable : dirNode.allFilePaths;
    let selectedCount = 0;
    for (const p of pathsToCount) {
      if (state.selectedPaths.has(p)) {
        selectedCount += 1;
      }
    }
    return {
      totalCount: dirNode.allFilePaths.length,
      selectedCount,
      allChecked: pathsToCount.length > 0 && selectedCount === pathsToCount.length,
      indeterminate: selectedCount > 0 && selectedCount < pathsToCount.length,
    };
  }

  function createFolderNodeElement(dirNode) {
    const container = document.createElement('div');
    container.className = 'tree-folder';

    const row = document.createElement('div');
    row.className = 'tree-row';
    if (IGNORED_DIRS.has(dirNode.name)) {
      row.classList.add('tree-row-ignored');
    }
    row.setAttribute('role', 'treeitem');

    const isExpanded = state.expandedDirs.has(dirNode.path);
    row.setAttribute('aria-expanded', String(isExpanded));

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'tree-check';
    checkbox.dataset.dirPath = dirNode.path;
    checkbox.setAttribute('aria-label', `Select folder ${dirNode.path}`);

    const folderStats = computeFolderSelectionState(dirNode);
    checkbox.checked = folderStats.allChecked;
    checkbox.indeterminate = folderStats.indeterminate;

    checkbox.addEventListener('change', () => {
      const selectable = getSelectablePathsInDir(dirNode);
      const targets = selectable.length > 0 ? selectable : dirNode.allFilePaths;
      if (checkbox.checked) {
        for (const p of targets) {
          state.selectedPaths.add(p);
        }
      } else {
        for (const p of dirNode.allFilePaths) {
          state.selectedPaths.delete(p);
        }
      }
      state.activePreset = '';
      state.activeFocus = '';
      updateFocusCardsUI();
      updatePresetChipsUI();
      renderExplorer();
      updateContextStats();
    });

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'folder-toggle-btn';
    toggleBtn.addEventListener('click', () => {
      if (state.expandedDirs.has(dirNode.path)) {
        state.expandedDirs.delete(dirNode.path);
      } else {
        state.expandedDirs.add(dirNode.path);
      }
      renderExplorer();
    });

    const caret = document.createElement('span');
    caret.className = 'folder-caret';
    caret.textContent = isExpanded ? '▾' : '▸';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'folder-name';
    nameSpan.textContent = `${dirNode.name}/`;

    const countSpan = document.createElement('span');
    countSpan.className = 'folder-count';
    countSpan.dataset.dirCountPath = dirNode.path;
    countSpan.textContent =
      folderStats.selectedCount > 0
        ? `${folderStats.selectedCount}/${folderStats.totalCount}`
        : `${folderStats.totalCount}`;

    toggleBtn.appendChild(caret);
    toggleBtn.appendChild(nameSpan);
    toggleBtn.appendChild(countSpan);

    row.appendChild(checkbox);
    row.appendChild(toggleBtn);
    container.appendChild(row);

    if (isExpanded) {
      const childrenWrap = document.createElement('div');
      childrenWrap.className = 'tree-children';
      childrenWrap.setAttribute('role', 'group');

      const childDirs = sortDirNodes(dirNode.dirs);
      for (const childDir of childDirs) {
        childrenWrap.appendChild(createFolderNodeElement(childDir));
      }

      const childFiles = dirNode.files.slice().sort((a, b) => a.name.localeCompare(b.name));
      for (const childFile of childFiles) {
        childrenWrap.appendChild(createFileRowElement(childFile, false));
      }

      container.appendChild(childrenWrap);
    }

    return container;
  }

  function syncFolderCheckboxes() {
    if (!state.treeRoot) return;
    const nodeByPath = new Map();

    function indexNodes(node) {
      if (node.path) nodeByPath.set(node.path, node);
      for (const child of node.dirs.values()) {
        indexNodes(child);
      }
    }
    indexNodes(state.treeRoot);

    const checkboxes = dom.fileTree.querySelectorAll('input.tree-check[data-dir-path]');
    checkboxes.forEach((cb) => {
      const node = nodeByPath.get(cb.dataset.dirPath);
      if (!node) return;
      const stats = computeFolderSelectionState(node);
      cb.checked = stats.allChecked;
      cb.indeterminate = stats.indeterminate;
    });

    const badges = dom.fileTree.querySelectorAll('.folder-count[data-dir-count-path]');
    badges.forEach((badge) => {
      const node = nodeByPath.get(badge.dataset.dirCountPath);
      if (!node) return;
      const stats = computeFolderSelectionState(node);
      badge.textContent =
        stats.selectedCount > 0
          ? `${stats.selectedCount}/${stats.totalCount}`
          : `${stats.totalCount}`;
    });
  }

  function renderExplorer() {
    dom.fileTree.replaceChildren();

    if (!state.explorerExpanded) {
      dom.visibleBulkBar.classList.add('hidden');
      return;
    }

    if (!state.treeRoot || state.files.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'tree-empty';
      empty.textContent = 'No files loaded.';
      dom.fileTree.appendChild(empty);
      dom.visibleBulkBar.classList.add('hidden');
      return;
    }

    const isFilteredView = state.searchQuery.trim().length > 0 || state.selectedOnly;
    dom.btnExpandAll.disabled = isFilteredView;
    dom.btnCollapseAll.disabled = isFilteredView;

    if (isFilteredView) {
      const matches = getFilteredFiles();
      dom.visibleBulkBar.classList.remove('hidden');
      dom.visibleMatchCount.textContent = `${matches.length} matching file${matches.length === 1 ? '' : 's'}`;

      if (matches.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'tree-empty';
        empty.textContent = state.selectedOnly
          ? 'No selected files match your current filter.'
          : 'No files match that path filter.';
        dom.fileTree.appendChild(empty);
        return;
      }

      const frag = document.createDocumentFragment();
      for (const file of matches) {
        frag.appendChild(createFileRowElement(file, true));
      }
      dom.fileTree.appendChild(frag);
      return;
    }

    dom.visibleBulkBar.classList.add('hidden');
    const frag = document.createDocumentFragment();

    const topDirs = sortDirNodes(state.treeRoot.dirs);
    for (const dirNode of topDirs) {
      frag.appendChild(createFolderNodeElement(dirNode));
    }

    const rootFiles = state.treeRoot.files.slice().sort((a, b) => a.name.localeCompare(b.name));
    for (const file of rootFiles) {
      frag.appendChild(createFileRowElement(file, false));
    }

    dom.fileTree.appendChild(frag);
  }

  /* -------------------- File Preview Modal -------------------- */

  function updateModalSelectButton() {
    const isSelected = state.selectedPaths.has(state.modalFilePath);
    dom.btnModalToggleSelect.textContent = isSelected ? 'Selected ✓' : 'Select';
    dom.btnModalToggleSelect.classList.toggle('btn-primary', isSelected);
    dom.btnModalToggleSelect.classList.toggle('btn-secondary', !isSelected);
  }

  async function openFileModal(file) {
    state.modalFilePath = file.path;
    dom.fileModalPath.textContent = file.path;
    dom.fileModalMeta.textContent = `${formatBytes(file.size)} · loading...`;
    dom.fileModalContent.textContent = 'Fetching read-only file content from GitHub...';
    updateModalSelectButton();
    dom.fileModal.classList.remove('hidden');

    try {
      const blob = await fetchBlobText(file);
      if (state.modalFilePath !== file.path) return;
      if (blob.skippedReason) {
        dom.fileModalMeta.textContent = `${formatBytes(file.size)} · ${blob.skippedReason}`;
        dom.fileModalContent.textContent = `[Preview unavailable: ${blob.skippedReason}]`;
      } else {
        const lineCount = blob.text ? blob.text.split('\n').length : 0;
        dom.fileModalMeta.textContent = `${formatBytes(file.size)} · ${formatNumber(lineCount)} lines`;
        dom.fileModalContent.textContent = blob.text;
      }
    } catch (err) {
      if (state.modalFilePath !== file.path) return;
      dom.fileModalMeta.textContent = formatBytes(file.size);
      dom.fileModalContent.textContent =
        err instanceof Error ? `Error loading file: ${err.message}` : 'Error loading file.';
    }
  }

  function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) {
      el.classList.add('hidden');
    }
    if (modalId === 'file-modal') {
      state.modalFilePath = '';
    }
  }

  /* -------------------- Connection & App Lifecycle -------------------- */

  function setBusy(busy, copyLabel) {
    state.isBusy = busy;
    dom.btnConnect.disabled = busy;
    dom.btnRefresh.disabled = busy;
    dom.btnReset.disabled = busy;
    dom.btnConnect.textContent = busy ? 'Connecting...' : 'Connect & Load Tree';

    if (busy && copyLabel) {
      dom.btnCopyContext.disabled = true;
      dom.btnPreviewPrompt.disabled = true;
      dom.btnCopyContext.textContent = copyLabel;
    } else if (!busy) {
      dom.btnCopyContext.textContent = 'Copy Context & Question';
      updateContextStats();
    }
  }

  function showConnectionError(msg) {
    if (!msg) {
      dom.connectionError.textContent = '';
      dom.connectionError.classList.add('hidden');
    } else {
      dom.connectionError.textContent = msg;
      dom.connectionError.classList.remove('hidden');
    }
  }

  function setConnectionPanelExpanded(expanded) {
    dom.connectionPanel.classList.toggle('hidden', !expanded);
    dom.btnToggleSettings.setAttribute('aria-expanded', String(expanded));
    if (state.files.length > 0) {
      dom.btnToggleSettings.textContent = expanded ? 'Hide Settings' : 'Settings';
    } else {
      dom.btnToggleSettings.textContent = 'Connect';
    }
  }

  async function connectAndLoad(owner, repo, branchInput, token) {
    if (state.isBusy) return;
    showConnectionError('');
    setBusy(true);

    try {
      const result = await loadRepositoryTree(owner, repo, branchInput, token);

      state.config = { owner, repo, branch: branchInput, token };
      saveStoredConfig(state.config);

      state.resolvedBranch = result.resolvedBranch;
      state.commitSha = result.commitSha;
      state.truncated = result.truncated;
      state.files = result.files;
      state.fileByPath = new Map(result.files.map((f) => [f.path, f]));
      state.treeRoot = buildTreeHierarchy(result.files);
      state.blobCache.clear();
      state.expandedDirs.clear();

      // Prune selected paths that no longer exist on this branch/refresh
      for (const path of Array.from(state.selectedPaths)) {
        if (!state.fileByPath.has(path)) {
          state.selectedPaths.delete(path);
        }
      }

      const shortSha = result.commitSha ? result.commitSha.slice(0, 7) : '';
      dom.connectionBadge.textContent = `${owner}/${repo} · ${result.resolvedBranch}${shortSha ? ` @ ${shortSha}` : ''}`;
      dom.repoFileCount.textContent = `${formatNumber(result.files.length)} files`;
      dom.truncatedWarning.classList.toggle('hidden', !result.truncated);

      dom.btnRefresh.classList.remove('hidden');
      dom.explorerWorkspace.classList.remove('hidden');
      dom.contextBar.classList.remove('hidden');

      setConnectionPanelExpanded(false);
      if (state.selectedPaths.size === 0) {
        applyFocus('overview', { silent: true });
      } else {
        updateFocusCardsUI();
        updateDetailModeUI();
        if (state.explorerExpanded) {
          renderExplorer();
        }
        updateContextStats();
      }
      showToast(`Loaded ${formatNumber(result.files.length)} files from ${owner}/${repo}.`);
    } catch (err) {
      showConnectionError(err instanceof Error ? err.message : 'Failed to connect.');
      setConnectionPanelExpanded(true);
    } finally {
      setBusy(false);
    }
  }

  function resetAllCredentialsAndState() {
    clearStoredConfig();

    state.config = { owner: '', repo: '', branch: '', token: '' };
    state.resolvedBranch = '';
    state.commitSha = '';
    state.truncated = false;
    state.files = [];
    state.fileByPath.clear();
    state.treeRoot = null;
    state.expandedDirs.clear();
    state.selectedPaths.clear();
    state.blobCache.clear();
    state.searchQuery = '';
    state.selectedOnly = false;
    state.detailMode = 'outline';
    state.activeFocus = 'overview';
    state.activePreset = '';
    state.explorerExpanded = false;
    state.lastTemplateText = '';
    state.modalFilePath = '';
    state.lastBuiltPrompt = '';

    dom.inputOwner.value = '';
    dom.inputRepo.value = '';
    dom.inputBranch.value = '';
    dom.inputToken.value = '';
    dom.inputToken.type = 'password';
    dom.btnToggleToken.textContent = 'Show';
    dom.inputSearch.value = '';
    dom.btnClearSearch.classList.add('hidden');
    dom.btnSelectedOnly.setAttribute('aria-pressed', 'false');
    dom.inputQuestion.value = '';

    dom.connectionBadge.textContent = 'Not connected';
    dom.repoFileCount.textContent = '0 files';
    dom.btnRefresh.classList.add('hidden');
    dom.explorerWorkspace.classList.add('hidden');
    dom.contextBar.classList.add('hidden');
    dom.truncatedWarning.classList.add('hidden');
    dom.fileTree.replaceChildren();
    showConnectionError('');
    setExplorerExpanded(false);
    updateFocusCardsUI();
    updateDetailModeUI();
    updatePresetChipsUI();
    setConnectionPanelExpanded(true);
    closeModal('file-modal');
    closeModal('copy-modal');
    showToast('Credentials and session data cleared.');
  }

  /* -------------------- Event Wiring -------------------- */

  function bindEvents() {
    dom.btnToggleSettings.addEventListener('click', () => {
      const isHidden = dom.connectionPanel.classList.contains('hidden');
      setConnectionPanelExpanded(isHidden);
    });

    dom.btnToggleToken.addEventListener('click', () => {
      const hidden = dom.inputToken.type === 'password';
      dom.inputToken.type = hidden ? 'text' : 'password';
      dom.btnToggleToken.textContent = hidden ? 'Hide' : 'Show';
    });

    dom.connectForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const owner = dom.inputOwner.value.trim();
      const repo = dom.inputRepo.value.trim();
      const branch = dom.inputBranch.value.trim();
      const token = dom.inputToken.value.trim();
      connectAndLoad(owner, repo, branch, token);
    });

    dom.btnRefresh.addEventListener('click', () => {
      if (!state.config.owner || !state.config.repo || !state.config.token) {
        setConnectionPanelExpanded(true);
        return;
      }
      connectAndLoad(
        state.config.owner,
        state.config.repo,
        state.config.branch,
        state.config.token
      );
    });

    dom.btnReset.addEventListener('click', () => {
      resetAllCredentialsAndState();
    });

    dom.focusGrid.addEventListener('click', (event) => {
      const card = event.target.closest('button[data-focus]');
      if (!card) return;
      applyFocus(card.dataset.focus);
    });

    [dom.detailModeOutline, dom.detailModeFull].forEach((btn) => {
      btn.addEventListener('click', () => {
        setDetailMode(btn.dataset.detailMode);
      });
    });

    dom.btnToggleExplorer.addEventListener('click', () => {
      setExplorerExpanded(!state.explorerExpanded);
    });

    dom.presetBar.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-preset]');
      if (!btn) return;
      applyPreset(btn.dataset.preset);
    });

    dom.inputSearch.addEventListener('input', () => {
      state.searchQuery = dom.inputSearch.value;
      dom.btnClearSearch.classList.toggle('hidden', state.searchQuery.length === 0);
      renderExplorer();
      updateContextStats();
    });

    dom.btnClearSearch.addEventListener('click', () => {
      state.searchQuery = '';
      dom.inputSearch.value = '';
      dom.btnClearSearch.classList.add('hidden');
      renderExplorer();
      updateContextStats();
    });

    dom.btnSelectedOnly.addEventListener('click', () => {
      state.selectedOnly = !state.selectedOnly;
      dom.btnSelectedOnly.setAttribute('aria-pressed', String(state.selectedOnly));
      renderExplorer();
      updateContextStats();
    });

    dom.btnExpandAll.addEventListener('click', () => {
      if (!state.treeRoot) return;
      function collectDirs(node) {
        for (const child of node.dirs.values()) {
          state.expandedDirs.add(child.path);
          collectDirs(child);
        }
      }
      collectDirs(state.treeRoot);
      renderExplorer();
    });

    dom.btnCollapseAll.addEventListener('click', () => {
      state.expandedDirs.clear();
      renderExplorer();
    });

    dom.btnSelectVisible.addEventListener('click', () => {
      const matches = getFilteredFiles();
      for (const f of matches) {
        if (!f.isBinary) {
          state.selectedPaths.add(f.path);
        }
      }
      state.activePreset = '';
      state.activeFocus = '';
      updateFocusCardsUI();
      updatePresetChipsUI();
      renderExplorer();
      updateContextStats();
    });

    dom.btnDeselectVisible.addEventListener('click', () => {
      const matches = getFilteredFiles();
      for (const f of matches) {
        state.selectedPaths.delete(f.path);
      }
      state.activePreset = '';
      state.activeFocus = '';
      updateFocusCardsUI();
      updatePresetChipsUI();
      renderExplorer();
      updateContextStats();
    });

    dom.toggleIncludeTree.addEventListener('change', () => {
      state.includeTree = dom.toggleIncludeTree.checked;
      dom.treeModeFull.disabled = !state.includeTree;
      dom.treeModeFiltered.disabled = !state.includeTree;
      updateContextStats();
    });

    [dom.treeModeFull, dom.treeModeFiltered].forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.treeMode;
        if (!mode || !state.includeTree) return;
        state.treeMode = mode;
        dom.treeModeFull.classList.toggle('active', mode === 'full');
        dom.treeModeFiltered.classList.toggle('active', mode === 'filtered');
        updateContextStats();
      });
    });

    dom.templateBar.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-template]');
      if (!btn) return;
      const text = PROMPT_TEMPLATES[btn.dataset.template];
      if (!text) return;
      dom.inputQuestion.value = text;
      state.lastTemplateText = text;
      updateContextStats();
      showToast('Template applied.');
    });

    dom.btnClearQuestion.addEventListener('click', () => {
      dom.inputQuestion.value = '';
      state.lastTemplateText = '';
      updateContextStats();
    });

    dom.inputQuestion.addEventListener('input', () => {
      if (dom.inputQuestion.value.trim() !== state.lastTemplateText) {
        state.lastTemplateText = '';
      }
      updateContextStats();
    });

    dom.btnPreviewPrompt.addEventListener('click', () => {
      handlePreviewPrompt();
    });

    dom.btnCopyContext.addEventListener('click', () => {
      handleCopyContext();
    });

    dom.btnModalToggleSelect.addEventListener('click', () => {
      if (!state.modalFilePath) return;
      if (state.selectedPaths.has(state.modalFilePath)) {
        state.selectedPaths.delete(state.modalFilePath);
      } else {
        state.selectedPaths.add(state.modalFilePath);
      }
      state.activePreset = '';
      state.activeFocus = '';
      updateFocusCardsUI();
      updatePresetChipsUI();
      updateModalSelectButton();
      renderExplorer();
      updateContextStats();
    });

    dom.btnCopyModalNow.addEventListener('click', async () => {
      const text = state.lastBuiltPrompt || dom.copyModalTextarea.value;
      if (!text) return;
      const ok = await writeTextToClipboardDirect(text);
      if (ok) {
        showToast('Copied to clipboard.');
        closeModal('copy-modal');
      } else {
        dom.copyModalTextarea.focus();
        dom.copyModalTextarea.select();
        showToast('Select All and Copy manually from the box below.');
      }
    });

    document.addEventListener('click', (event) => {
      const target = event.target.closest('[data-close-modal]');
      if (target) {
        closeModal(target.dataset.closeModal);
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeModal('file-modal');
        closeModal('copy-modal');
      }
    });
  }

  function init() {
    bindEvents();
    const saved = readStoredConfig();
    if (saved) {
      dom.inputOwner.value = saved.owner;
      dom.inputRepo.value = saved.repo;
      dom.inputBranch.value = saved.branch;
      dom.inputToken.value = saved.token;

      if (saved.owner && saved.repo && saved.token) {
        connectAndLoad(saved.owner, saved.repo, saved.branch, saved.token);
      }
    }
  }

  init();
})();
