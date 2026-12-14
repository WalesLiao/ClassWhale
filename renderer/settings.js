'use strict';
/**
 * 设置窗口渲染端。
 */

const el = {
  providers: document.getElementById('providers'),
  dsBox: document.getElementById('deepseekBox'),
  dsKey: document.getElementById('dsKey'),
  dsBase: document.getElementById('dsBase'),
  model: document.getElementById('model'),
  models: document.getElementById('models'),
  btnLoad: document.getElementById('btnLoad'),
  btnProbe: document.getElementById('btnProbe'),
  onTop: document.getElementById('onTop'),
  startHidden: document.getElementById('startHidden'),
  btnRecenter: document.getElementById('btnRecenter'),
  btnClose: document.getElementById('btnClose'),
  status: document.getElementById('status'),
};

let config = null;

function setStatus(text, isError = false) {
  if (!el.status) return;
  el.status.textContent = text;
  el.status.classList.toggle('err', isError);
}

/**
 * 渲染供应商列表。
 *
 * 这是设置页的核心——用户在这里选择用哪个模型。
 * 每一项显示：名称、说明、选中状态。
 */
function renderProviders() {
  if (!el.providers || !config?.providers) return;

  el.providers.innerHTML = '';

  for (const p of config.providers) {
    const node = document.createElement('div');
    node.className = 'pv';
    node.dataset.on = String(p.id === config.provider);

    node.innerHTML = '<span class="dot"></span><span class="meta"><b></b><small></small></span>';
    node.querySelector('b').textContent = p.label;
    node.querySelector('small').textContent = p.describe;

    node.addEventListener('click', async () => {
      config = await window.whale.setConfig({
        provider: p.id,
        model: p.defaultModel,
      });
      apply();
      setStatus(`已切换到 ${p.label}`);
    });

    el.providers.appendChild(node);
  }
}

/** 把 config 反映到界面。 */
function apply() {
  renderProviders();

  if (el.dsBox) {
    el.dsBox.hidden = config.provider !== 'deepseek';
  }
  if (el.dsKey) {
    el.dsKey.placeholder = config.deepseek?.hasKey ? '已保存（留空不改）' : 'sk-…';
  }
  if (el.dsBase) {
    el.dsBase.value = config.deepseek?.baseUrl ?? '';
  }
  if (el.model) {
    el.model.value = config.model ?? '';
  }
  if (el.onTop) {
    el.onTop.checked = config.ui?.alwaysOnTop !== false;
  }
  if (el.startHidden) {
    el.startHidden.checked = config.ui?.startHidden !== false;
  }
}

/* ---------------- 事件 ---------------- */

el.btnClose?.addEventListener('click', () => window.whale.closeSettings());

el.dsKey?.addEventListener('change', async () => {
  const v = el.dsKey.value.trim();
  if (v === '') return;
  config = await window.whale.setConfig({ deepseek: { apiKey: v } });
  el.dsKey.value = '';
  apply();
  setStatus('API Key 已保存');
});

el.dsBase?.addEventListener('change', async () => {
  config = await window.whale.setConfig({
    deepseek: { baseUrl: el.dsBase.value.trim() || 'https://api.deepseek.com' },
  });
  apply();
  setStatus('接口地址已保存');
});

el.model?.addEventListener('change', async () => {
  config = await window.whale.setConfig({ model: el.model.value.trim() });
  apply();
  setStatus('模型名已保存');
});

el.btnLoad?.addEventListener('click', async () => {
  setStatus('正在拉取…');
  const result = await window.whale.listModels(config.provider);

  if (!result.ok) {
    setStatus(result.message || '拉取失败', true);
    return;
  }

  el.models.innerHTML = '';
  for (const m of result.models) {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.dataset.on = String(m.id === config.model);
    chip.textContent = m.name;

    if (m.free) {
      const tag = document.createElement('span');
      tag.className = 'free';
      tag.textContent = '免费';
      chip.appendChild(tag);
    }

    chip.addEventListener('click', async () => {
      config = await window.whale.setConfig({ model: m.id });
      apply();
      [...el.models.children].forEach((c) => (c.dataset.on = 'false'));
      chip.dataset.on = 'true';
      setStatus(`已选择 ${m.name}`);
    });

    el.models.appendChild(chip);
  }
  setStatus(`拉到 ${result.models.length} 个模型`);
});

el.btnProbe?.addEventListener('click', async () => {
  setStatus('正在检查…');
  const r = await window.whale.probeProvider(config.provider);
  setStatus(r.message, !r.ok);
});

el.onTop?.addEventListener('change', async () => {
  config = await window.whale.setConfig({ ui: { alwaysOnTop: el.onTop.checked } });
  apply();
});

el.startHidden?.addEventListener('change', async () => {
  config = await window.whale.setConfig({ ui: { startHidden: el.startHidden.checked } });
  apply();
  setStatus(el.startHidden.checked ? '下次启动将隐藏到托盘' : '下次启动将直接显示');
});

el.btnRecenter?.addEventListener('click', () => {
  window.whale.recenter();
  setStatus('已回到右下角');
});

/* ---------------- 启动 ---------------- */

async function boot() {
  try {
    const info = await window.whale.info();
    config = info.config;
    apply();
    setStatus(`配置文件：${info.configPath}`);
  } catch (error) {
    setStatus('加载配置失败：' + error.message, true);
  }
}

boot();
