/*
 * chart-view.js
 * 個股圖用 TradingView 的 Lightweight Charts（開源、從 CDN 載入、不用金鑰）。
 * 選它是因為 K 線和成交量長條是它本來就會畫的，不必再接一套外掛。
 * 市值圓餅圖仍用 Chart.js。
 *
 * 每次重畫個股圖要先 chart.remove()，否則同一個容器會留下舊圖。
 * options 都可省略：不傳時仍是美元、有成交量、只保留一張個股圖。
 * 台股頁會傳 pricePrefix、hideVolume，並用 slot 同時留著個股圖和加權指數。
 */
(function () {
  'use strict';

  var charts = {};
  var pieChart = null;

  var PIE_COLORS = ['#1c3b32', '#c46b2c', '#1d4e89', '#8a6a2f', '#6b4c7a', '#3d6b58', '#a33b3b', '#4d6d7a'];
  var OTHER_COLOR = '#b9aea0';

  function clear(slot) {
    var key = slot || 'price';
    if (charts[key]) {
      charts[key].remove();
      delete charts[key];
    }
  }

  function withAlpha(hex, alpha) {
    var h = String(hex || '').replace('#', '');
    if (h.length !== 6) return 'rgba(28,59,50,' + alpha + ')';
    var r = parseInt(h.slice(0, 2), 16);
    var g = parseInt(h.slice(2, 4), 16);
    var b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }

  // 同一天若出現兩筆，Lightweight Charts 會拒絕。留下最後一筆。
  function uniqueBars(points) {
    var map = {};
    var order = [];
    points.forEach(function (point) {
      if (!point) return;
      var key = Number.isFinite(point.time) ? String(point.time) : point.date;
      if (!key) return;
      if (!map[key]) order.push(key);
      map[key] = point;
    });
    return order.map(function (key) { return map[key]; });
  }

  function formatVolume(value) {
    if (typeof Portfolio !== 'undefined' && Portfolio.formatVolume) return Portfolio.formatVolume(value);
    return String(value);
  }

  // style 是 'line' 或 'candle'。upColor / downColor 跟著綠漲紅跌或紅漲綠跌。
  function render(container, points, options) {
    if (typeof LightweightCharts === 'undefined') return false;
    var slot = (options && options.slot) || 'price';
    clear(slot);
    var bars = uniqueBars(points);
    if (!bars.length) return false;
    var style = options && options.style === 'candle' ? 'candle' : 'line';
    var up = (options && options.upColor) || '#0b7a43';
    var down = (options && options.downColor) || '#c62828';
    var hideVolume = !!(options && options.hideVolume);
    var formatPrice = (options && typeof options.priceFormatter === 'function')
      ? options.priceFormatter
      : function (price) {
        var prefix = options && options.pricePrefix != null ? options.pricePrefix : 'US$';
        return prefix + Number(price).toFixed(2);
      };

    try {
        var wheelZoom = !options || options.wheelZoom !== false;
        var priceChart = LightweightCharts.createChart(container, {
        autoSize: true,
        layout: {
          background: { type: 'solid', color: '#fffaf2' },
          textColor: '#6f6256',
          fontFamily: '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif',
        },
        grid: {
          vertLines: { color: '#f3ecdf' },
          horzLines: { color: '#f3ecdf' },
        },
        rightPriceScale: { borderColor: '#e4d8c6' },
        timeScale: { borderColor: '#e4d8c6' },
        crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
        handleScroll: {
          mouseWheel: wheelZoom,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: false,
        },
        handleScale: {
          mouseWheel: wheelZoom,
          pinch: true,
          axisPressedMouseMove: true,
        },
        localization: {
          locale: 'zh-TW',
          priceFormatter: formatPrice,
        },
      });
      charts[slot] = priceChart;

      var priceSeries;
      if (style === 'candle') {
        priceSeries = priceChart.addCandlestickSeries({
          upColor: up,
          downColor: down,
          borderUpColor: up,
          borderDownColor: down,
          wickUpColor: up,
          wickDownColor: down,
        });
        priceSeries.setData(bars.map(function (point) {
          return {
            time: Number.isFinite(point.time) ? point.time : point.date,
            open: point.open,
            high: point.high,
            low: point.low,
            close: point.close,
          };
        }));
      } else {
        priceSeries = priceChart.addLineSeries({ color: '#1c3b32', lineWidth: 2 });
        priceSeries.setData(bars.map(function (point) {
          return { time: Number.isFinite(point.time) ? point.time : point.date, value: point.close };
        }));
      }
      priceSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.08, bottom: hideVolume ? 0.08 : 0.28 },
      });

      // 成交量畫在同一張圖的下方，用另一條價格軸，避免和股價擠在一起。
      // 加權指數的公開日資料沒有成交量，台股頁會把 hideVolume 設為 true。
      if (!hideVolume) {
        var volume = priceChart.addHistogramSeries({
          priceScaleId: 'volume',
          priceFormat: {
            type: 'custom',
            minMove: 1,
            formatter: function (value) { return formatVolume(value); },
          },
        });
        volume.setData(bars.map(function (point) {
          var rising = point.close >= point.open;
          var shares = Number.isFinite(point.volume) ? point.volume : 0;
          return {
            time: Number.isFinite(point.time) ? point.time : point.date,
            value: shares,
            color: withAlpha(rising ? up : down, 0.45),
          };
        }));
        priceChart.priceScale('volume').applyOptions({
          scaleMargins: { top: 0.78, bottom: 0 },
        });
      }
      if (options && options.visibleRange && options.visibleRange.from && options.visibleRange.to) {
        priceChart.timeScale().setVisibleRange({
          from: options.visibleRange.from,
          to: options.visibleRange.to,
        });
      } else {
        priceChart.timeScale().fitContent();
      }
      return true;
    } catch (error) {
      clear(slot);
      return false;
    }
  }

  function clearPie() {
    if (pieChart) {
      pieChart.destroy();
      pieChart = null;
    }
  }

  // slices: [{ label, value, ratio }]，ratio 是 0 到 1。
  function renderPie(canvas, slices, options) {
    if (typeof Chart === 'undefined') return false;
    clearPie();
    if (!slices || !slices.length) return false;
    try {
      Chart.defaults.font.family = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';
      var currency = (options && options.currency) || 'USD';
      var money = currency === 'TWD'
        ? { format: function (value) {
          if (typeof TwHoldings !== 'undefined' && TwHoldings.formatTwd) return TwHoldings.formatTwd(value);
          var n = Number(value);
          var amount = new Intl.NumberFormat('zh-TW', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }).format(Math.abs(n));
          return (n < 0 ? '-' : '') + 'NT$' + amount;
        } }
        : new Intl.NumberFormat('zh-TW', {
          style: 'currency',
          currency: 'USD',
          maximumFractionDigits: 0,
        });
      var percent = new Intl.NumberFormat('zh-TW', {
        style: 'percent',
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });
      pieChart = new Chart(canvas, {
        type: 'pie',
        data: {
          labels: slices.map(function (slice) { return slice.label; }),
          datasets: [{
            data: slices.map(function (slice) { return slice.value; }),
            backgroundColor: slices.map(function (slice, index) {
              return slice.label === '其他' ? OTHER_COLOR : PIE_COLORS[index % PIE_COLORS.length];
            }),
            borderColor: '#fffaf2',
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom' },
            tooltip: {
              callbacks: {
                label: function (item) {
                  var slice = slices[item.dataIndex];
                  return slice.label + ' ' + money.format(slice.value) + '（' + percent.format(slice.ratio) + '）';
                },
              },
            },
          },
          // 手機點一下也要看得到金額和占比。
          events: ['mousemove', 'mouseout', 'click', 'touchstart', 'touchmove'],
        },
      });
      return true;
    } catch (error) {
      clearPie();
      return false;
    }
  }

  window.ChartView = {
    render: render,
    clear: clear,
    renderPie: renderPie,
    clearPie: clearPie,
  };
})();
