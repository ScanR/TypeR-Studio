use crate::Image;

pub fn remove_background(image: Image<'_>, out: &mut [u8], tolerance: f64) {
    let Image {
        width: w,
        height: h,
        pixels,
        ..
    } = image;
    let n = w * h;
    let edge = || {
        (0..w)
            .flat_map(|x| [x, n - w + x])
            .chain((1..h - 1).flat_map(|y| [y * w, y * w + w - 1]))
    };
    let mut counts = vec![[0u64; 5]; 4097];
    let mut used = Vec::new();
    for i in edge() {
        let p = &pixels[i * 4..i * 4 + 4];
        let key = if p[3] == 0 {
            4096
        } else {
            ((p[0] as usize >> 4) << 8) + ((p[1] as usize >> 4) << 4) + (p[2] as usize >> 4)
        };
        let c = &mut counts[key];
        if c[4] == 0 {
            used.push(key);
        }
        for k in 0..4 {
            c[k] += p[k] as u64;
        }
        c[4] += 1;
    }
    // Stable ordering is significant when more than eight bins are tied.
    used.sort_by_key(|&key| std::cmp::Reverse(counts[key][4]));
    let cutoff = counts[used[0]][4] as f64 * 0.1;
    let palette: Vec<_> = used
        .into_iter()
        .take(8)
        .map(|key| counts[key])
        .filter(|c| c[4] as f64 >= cutoff && c[3] != 0)
        .map(|c| [c[0], c[1], c[2]].map(|v| v as f64 / c[4] as f64))
        .collect();
    let limit = tolerance * tolerance * 3.;
    let mut seen = vec![false; n];
    let mut queue = std::collections::VecDeque::with_capacity((w + h) * 2);
    let mut add = |i: usize, queue: &mut std::collections::VecDeque<usize>| {
        if seen[i] {
            return;
        }
        seen[i] = true;
        let p = &mut out[i * 4..i * 4 + 4];
        if p[3] == 0
            || palette.iter().any(|[r, g, b]| {
                let dr = p[0] as f64 - r;
                let dg = p[1] as f64 - g;
                let db = p[2] as f64 - b;
                dr * dr + dg * dg + db * db <= limit
            })
        {
            p[3] = 0;
            queue.push_back(i);
        }
    };
    for i in edge() {
        add(i, &mut queue);
    }
    while let Some(i) = queue.pop_front() {
        let x = i % w;
        if x > 0 {
            add(i - 1, &mut queue);
        }
        if x + 1 < w {
            add(i + 1, &mut queue);
        }
        if i >= w {
            add(i - w, &mut queue);
        }
        if i + w < n {
            add(i + w, &mut queue);
        }
    }
}
