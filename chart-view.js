/*
 * chart-view.js
 * 用 Chart.js（在 index.html 用 CDN 載入）把每日收盤價畫成折線。
 * 每次重畫前都要先銷毀舊圖，否則 Chart.js 會抱怨同一張畫布被用了兩次。
 */
(function () {
  'use strict';

  var chart = null;

  function clear() {
    if (chart) {
      chart.destroy();
      chart = null;
    }
  }

  function render(canvas, points) {
    if (typeof Chart === 'undefined') return false;
    clear();

    var labels = points.map(function (point) { return point.date; });
    var closes = points.map(function (point) { return point.close; });
    var showDots = points.length <= 40;

    try {
      Chart.defaults.font.family = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';
      chart = new Chart(canvas, {
        type: 'line',
        data: {
          labels: labels,
          datasets: [{
            data: closes,
            borderColor: '#1c3b32',
            backgroundColor: 'rgba(28, 59, 50, 0.12)',
            fill: true,
            tension: 0.15,
            pointRadius: showDots ? 2 : 0,
            pointHoverRadius: 4,
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 400 },
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: function (item) {
                  var value = item.parsed.y;
                  return '收盤 US$' + Number(value).toFixed(2);
                },
              },
            },
          },
          scales: {
            x: {
              ticks: { maxTicksLimit: 6, color: '#6f6256' },
              grid: { display: false },
            },
            y: {
              ticks: {
                color: '#6f6256',
                callback: function (value) { return 'US$' + value; },
              },
            },
          },
        },
      });
      return true;
    } catch (error) {
      clear();
      return false;
    }
  }

  window.ChartView = {
    render: render,
    clear: clear,
  };
})();
