// 點陣圖：# 墨、o 黃、w 白、b 藍、r 紅、g 綠、. 透明
(function () {
  const P = { '#': '#17130A', o: '#FFC400', w: '#FFFFFF', b: '#2F55FF', r: '#F2452E', g: '#1FA463', s: '#C9C3B4' };
  const B = {
    laptop: ['..####################..', '..#wwwwwwwwwwwwwwwwww#..', '..#w###w#w#w##w#w###w#..', '..#w#w#w##ww#w#ww#w#w#..', '..#w###ww#w##ww#w###w#..', '..#wwwwww##w#w#wwwwww#..', '..#w#w##w#ww##w##w#ww#..', '..#ww#wwww##wwww#w##w#..', '..#w###w#w#w#w##w#w#w#..', '..#w#w#ww#w##ww#ww#ww#..', '..#w###w#ww#w#w##w##w#..', '..#wwwwwwwwwwwwwwwwww#..', '..####################..', '########################', '#ssssssss######ssssssss#', '########################'],
    phone: ['....############....', '....#wwww##wwww#....', '....#wwwwwwwwww#....', '....#w###w####w#....', '....#w#w#w#w##w#....', '....#w###ww##ww#....', '....#wwww#w##ww#....', '....#w#w##w#w#w#....', '....rrrrrrrrrrrr....', '....#ww##w##www#....', '....#w###w#w##w#....', '....#w#w#ww##ww#....', '....#w###w#w##w#....', '....#wwwwwwwwww#....', '....#wwww##wwww#....', '....############....'],
    swap: ['########................', '#wwwwww#......#.........', '#w####w#......##........', '#wwwwww##########.......', '#w###ww##########.......', '#wwwwww#......##........', '########......#.........', '................########', '.........#......#bbbbbb#', '........##......#bwwbbb#', '.......##########bwwbob#', '.......##########bbbooo#', '........##......#gggggg#', '.........#......#gggggg#', '................########', '........................'],
    server: ['..################..', '..#oooooooooooooo#..', '..#o##oooooooo##o#..', '..#oooooooooooooo#..', '..################..', '..#wwwwwwwwwwwwww#..', '..#ww##wwwwww##ww#..', '..#ww##wwwwww##ww#..', '..#wwwwwwwwwwwwww#..', '..#www#wwwwww#www#..', '..#wwww######wwww#..', '..#wwwwwwwwwwwwww#..', '..################..', '....##........##....', '....##........##....', '...####......####...'],
    sleep: ['..............#####.', '.................#..', '..################..', '..#oooooooooooooo#..', '..#o##oooooooo##o#..', '..################..', '..#wwwwwwwwwwwwww#..', '..#wwwwwwwwwwwwww#..', '..#w####wwww####w#..', '..#wwwwwwwwwwwwww#..', '..#wwwwww##wwwwww#..', '..#wwwwwwwwwwwwww#..', '..################..', '....##........##....', '....##........##....', '...####......####...'],
    text: ['############', '#wwwwwwwwww#', '#w########w#', '#wwwwwwwwww#', '#w########w#', '#wwwwwwwwww#', '#w#####wwww#', '#wwwwwwwwww#', '############'],
    link: ['..####......', '.#bbbb##....', '#bb##bbb#...', '#b#..##b####', '#b#.#bb##bb#', '#bb#bb##.#b#', '.#bbb#####b#', '..####bbbb#.', '......####..'],
    image: ['############', '#bbbbbbbbbb#', '#bwwbbbbbbb#', '#bwwbbbgbbb#', '#bbbbbgggbb#', '#bbgbgggggb#', '#bggggggggg#', '#gggggggggg#', '############'],
    key: ['############', '#wwwwwwwwww#', '#w#www#www##', '#w#www#ww#w#', '#ww#w#wwwww#', '#ww#w#w##ww#', '#www#www#ww#', '#wwwwwwwwww#', '############'],
    logo: ['..###..', '##...##', '#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'],
    brick: ['############', '#rrr#rrrr#r#', '#rrr#rrrr#r#', '############', '#r#rrrr#rrr#', '#r#rrrr#rrr#', '############', '#rrr#rrrr#r#', '#rrr#rrrr#r#', '############']
  };

  function createSvgEl(name) {
    const r = B[name];
    if (!r) return null;
    const w = Math.max(...r.map((x) => x.length));
    const h = r.length;
    const by = {};
    r.forEach((row, y) => {
      for (let x = 0; x < row.length; ) {
        const c = row[x];
        if (c === '.' || !P[c]) {
          x++;
          continue;
        }
        let k = 1;
        while (row[x + k] === c) k++;
        (by[c] = by[c] || []).push('M' + x + ' ' + y + 'h' + k + 'v1h-' + k + 'z');
        x += k;
      }
    });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    for (const c in by) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('fill', P[c]);
      path.setAttribute('d', by[c].join(''));
      svg.appendChild(path);
    }
    return svg;
  }

  window.renderBitmaps = function (root = document) {
    root.querySelectorAll('[data-bm]').forEach((el) => {
      const svg = createSvgEl(el.dataset.bm);
      if (svg) {
        el.replaceChildren(svg);
      }
    });
  };

  document.addEventListener('DOMContentLoaded', () => window.renderBitmaps(document));
})();
