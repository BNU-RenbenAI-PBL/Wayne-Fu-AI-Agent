/* ============================================================
   行业罗盘 · 图表模块
   ------------------------------------------------------------
   选型原则（写在这里，方便答辩时解释）：
     · 来源年份  → 折线：单一序列、随时间变化
     · 证据构成  → 环形饼图：部分与整体，3 类，差异明显
     · 起薪区间  → 条形：比较区间，条形比饼图更准
     · 准备阶段  → 阶梯：阶段递进，职业路径的标准隐喻
   全部手写 SVG/HTML，不依赖任何图表库，离线可用。
   ============================================================ */

(() => {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';

  function token(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  function el(tag, attrs = {}, text) {
    const node = document.createElementNS(NS, tag);
    Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
    if (text != null) node.textContent = text;
    return node;
  }

  function card(title, note) {
    const figure = document.createElement('figure');
    figure.className = 'chart-card';
    figure.innerHTML =
      '<figcaption class="chart-head">' +
      `<h4>${escapeHtml(title || '')}</h4>` +
      (note ? `<p>${escapeHtml(note)}</p>` : '') +
      '</figcaption>' +
      '<div class="chart-body"></div>';
    return figure;
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  /* ---------------- 环形饼图 ---------------- */

  function donut(host, options) {
    const segments = (options.segments || []).filter((item) => item.value > 0);
    if (!segments.length) return;
    const figure = card(options.title, options.note);
    host.appendChild(figure);
    const body = figure.querySelector('.chart-body');

    const total = segments.reduce((sum, item) => sum + item.value, 0);
    const size = 168;
    const radius = 62;
    const stroke = 20;
    const circumference = 2 * Math.PI * radius;

    const svg = el('svg', {
      viewBox: `0 0 ${size} ${size}`,
      class: 'donut-svg',
      role: 'img',
      'aria-label': options.title || '占比图',
    });
    const group = el('g', { transform: `rotate(-90 ${size / 2} ${size / 2})` });
    let offset = 0;
    segments.forEach((item, index) => {
      const length = (item.value / total) * circumference;
      const circle = el('circle', {
        cx: size / 2,
        cy: size / 2,
        r: radius,
        fill: 'none',
        stroke: item.color,
        'stroke-width': stroke,
        'stroke-dasharray': `${length - 2} ${circumference - length + 2}`,
        'stroke-dashoffset': -offset,
        'stroke-linecap': 'butt',
      });
      circle.style.opacity = index === 0 ? '1' : '0.9';
      group.appendChild(circle);
      offset += length;
    });
    svg.appendChild(group);

    const valueText = el('text', {
      x: size / 2,
      y: size / 2 - 2,
      'text-anchor': 'middle',
      class: 'donut-value',
    }, options.centerValue || String(total));
    const labelText = el('text', {
      x: size / 2,
      y: size / 2 + 18,
      'text-anchor': 'middle',
      class: 'donut-label',
    }, options.centerLabel || '条证据');
    svg.appendChild(valueText);
    svg.appendChild(labelText);

    const legend = document.createElement('ul');
    legend.className = 'donut-legend';
    legend.innerHTML = segments.map((item) => (
      '<li>' +
      `<i style="background:${item.color}"></i>` +
      `<span>${escapeHtml(item.label)}</span>` +
      `<strong>${Math.round((item.value / total) * 100)}%</strong>` +
      '</li>'
    )).join('');

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'donut-body';
    bodyWrap.appendChild(svg);
    bodyWrap.appendChild(legend);
    body.appendChild(bodyWrap);
  }

  /* ---------------- 折线图 ---------------- */

  function line(host, options) {
    const points = options.points || [];
    if (points.length < 2) return;
    const figure = card(options.title, options.note);
    host.appendChild(figure);
    const body = figure.querySelector('.chart-body');

    const width = 360;
    const height = 170;
    const pad = { top: 18, right: 16, bottom: 28, left: 30 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const maxValue = Math.max(1, ...points.map((point) => point.value));
    const yMax = Math.max(2, Math.ceil(maxValue * 1.2));

    const x = (index) => pad.left + (points.length === 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
    const y = (value) => pad.top + innerH - (value / yMax) * innerH;

    const svg = el('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'line-svg',
      role: 'img',
      'aria-label': options.title || '趋势图',
    });

    const gridColor = token('--hairline', '#E3DAC7');
    const inkFaint = token('--ink-faint', '#8A948D');
    const accent = token('--brass', '#B0813A');

    [0, yMax / 2, yMax].forEach((value) => {
      const lineY = y(value);
      svg.appendChild(el('line', {
        x1: pad.left, y1: lineY, x2: width - pad.right, y2: lineY,
        stroke: gridColor, 'stroke-width': 1, 'stroke-dasharray': value === 0 ? '' : '3 4',
      }));
      svg.appendChild(el('text', {
        x: pad.left - 8, y: lineY + 3.5, 'text-anchor': 'end', class: 'chart-axis',
      }, String(Math.round(value))));
    });

    const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ');
    const area = `${path} L${x(points.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
    svg.appendChild(el('path', { d: area, fill: accent, opacity: '0.10' }));
    svg.appendChild(el('path', {
      d: path, fill: 'none', stroke: accent, 'stroke-width': 2,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round',
    }));

    points.forEach((point, index) => {
      const cx = x(index);
      const cy = y(point.value);
      svg.appendChild(el('circle', {
        cx, cy, r: 3.2, fill: token('--surface', '#FFFDF8'),
        stroke: accent, 'stroke-width': 1.6,
      }));
      const showLabel = points.length <= 9 || index % 2 === 0 || index === points.length - 1;
      if (showLabel) {
        svg.appendChild(el('text', {
          x: cx, y: height - 10, 'text-anchor': 'middle', class: 'chart-axis',
        }, point.label));
      }
      if (point.value > 0 && (index === points.length - 1 || points.length <= 8)) {
        svg.appendChild(el('text', {
          x: cx, y: cy - 9, 'text-anchor': 'middle', class: 'chart-value',
        }, String(point.value)));
      }
    });

    if (options.unit) {
      svg.appendChild(el('text', {
        x: width - pad.right, y: 12, 'text-anchor': 'end', class: 'chart-axis',
      }, options.unit));
    }

    body.appendChild(svg);
    void inkFaint;
  }

  /* ---------------- 区间条形图 ---------------- */

  function rangeBars(host, options) {
    const rows = options.rows || [];
    if (rows.length < 2) return;
    const figure = card(options.title, options.note);
    host.appendChild(figure);
    const body = figure.querySelector('.chart-body');

    const width = 360;
    const rowHeight = 46;
    const pad = { top: 16, right: 52, bottom: 26, left: 74 };
    const height = pad.top + rows.length * rowHeight + pad.bottom;
    const innerW = width - pad.left - pad.right;
    const maxValue = Math.max(...rows.map((row) => row.high));
    const domainMin = 0;
    const domainMax = Math.max(10, Math.ceil(maxValue / 10) * 10);
    const scale = (value) => pad.left + ((value - domainMin) / (domainMax - domainMin)) * innerW;

    const svg = el('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'bar-svg',
      role: 'img',
      'aria-label': options.title || '区间图',
    });
    const gridColor = token('--hairline', '#E3DAC7');
    const accent = token('--accent', '#14453C');
    const brass = token('--brass', '#B0813A');

    [domainMin, Math.round((domainMin + domainMax) / 2), domainMax].forEach((value) => {
      svg.appendChild(el('line', {
        x1: scale(value), y1: pad.top - 4, x2: scale(value), y2: height - pad.bottom + 4,
        stroke: gridColor, 'stroke-width': 1, 'stroke-dasharray': '3 4',
      }));
      svg.appendChild(el('text', {
        x: scale(value), y: height - 8, 'text-anchor': 'middle', class: 'chart-axis',
      }, String(value)));
    });

    rows.forEach((row, index) => {
      const cy = pad.top + index * rowHeight + rowHeight / 2;
      const x1 = scale(row.low);
      const x2 = scale(row.high);
      svg.appendChild(el('text', {
        x: pad.left - 12, y: cy + 4, 'text-anchor': 'end', class: 'chart-row-label',
      }, row.label));
      svg.appendChild(el('rect', {
        x: pad.left, y: cy - 1, width: innerW, height: 8, rx: 4,
        fill: token('--surface-2', '#F8F4EA'),
      }));
      if (x2 - x1 < 7) {
        // 只有一个数（例如“3.8K”）时画一个点，避免出现看不见的细条
        svg.appendChild(el('circle', {
          cx: x1, cy, r: 6,
          fill: index === 0 ? accent : brass, opacity: '0.85',
        }));
      } else {
        svg.appendChild(el('rect', {
          x: x1, y: cy - 7, width: x2 - x1, height: 20, rx: 6,
          fill: index === 0 ? accent : brass, opacity: '0.85',
        }));
      }
      const valueText = row.low === row.high ? String(row.low) : `${row.low}–${row.high}`;
      svg.appendChild(el('text', {
        x: x2 + 8, y: cy + 4, class: 'chart-bar-value',
      }, valueText));
    });

    if (options.unit) {
      svg.appendChild(el('text', {
        x: width - 8, y: 12, 'text-anchor': 'end', class: 'chart-axis',
      }, options.unit));
    }

    body.appendChild(svg);
  }

  /* ---------------- 阶梯式准备路径 ---------------- */

  function staircase(host, options) {
    const stages = options.stages || [];
    if (!stages.length) return;
    host.innerHTML = stages.map((stage, index) => (
      '<li class="stair-step" style="--rise:' + (stages.length - 1 - index) + '">' +
        '<div class="stair-top">' +
          `<span class="stair-num">${String(index + 1).padStart(2, '0')}</span>` +
          `<span class="stair-name">${escapeHtml(stage.name || '')}</span>` +
        '</div>' +
        (stage.focus ? `<p class="stair-focus">${escapeHtml(stage.focus)}</p>` : '') +
        (stage.actions && stage.actions.length
          ? '<ul class="stair-actions">' +
            stage.actions.map((action) => `<li>${escapeHtml(action)}</li>`).join('') +
            '</ul>'
          : '') +
        (stage.deadline ? `<span class="stair-deadline">${escapeHtml(stage.deadline)}</span>` : '') +
      '</li>'
    )).join('');
  }

  window.LuopanCharts = { donut, line, rangeBars, staircase };
})();
