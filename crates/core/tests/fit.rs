//! Curve fitting: polylines → few smooth Béziers, corners kept, accuracy within tolerance.

use pilight_core::fit::{fit_paths, FitOptions};
use pilight_core::model::{Path, Pt};
use pilight_core::trace::trace;

const TOL: f64 = 0.05;

fn opts() -> FitOptions {
    FitOptions { tolerance: TOL, corner_angle: 50.0 }
}

fn seg_dist(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 { (((p.x - a.x) * dx + (p.y - a.y) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    (p.x - (a.x + t * dx)).hypot(p.y - (a.y + t * dy))
}

/// Worst distance from any point of `a` to polyline `b` (both directions = Hausdorff).
fn hausdorff(a: &[Pt], b: &[Pt], closed: bool) -> f64 {
    let one = |from: &[Pt], to: &[Pt]| {
        from.iter()
            .map(|p| {
                let n = to.len();
                let segs = if closed { n } else { n - 1 };
                (0..segs).map(|i| seg_dist(*p, to[i], to[(i + 1) % n])).fold(f64::INFINITY, f64::min)
            })
            .fold(0.0, f64::max)
    };
    one(a, b).max(one(b, a))
}

fn fit_one(pts: Vec<Pt>, closed: bool) -> Path {
    fit_paths(&[Path::new(pts, closed)], opts()).remove(0)
}

fn nodes(p: &Path) -> usize {
    p.nodes.as_ref().map(|n| n.len()).unwrap_or(p.pts.len())
}

#[test]
fn noisy_circle_becomes_a_few_smooth_curves() {
    let mut seed = 1u64;
    let mut rnd = || {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((seed >> 33) as f64 / (1u64 << 31) as f64 - 0.5) * 0.02 // ±0.01 mm
    };
    let pts: Vec<Pt> = (0..360).map(|i| {
        let a = (i as f64).to_radians();
        Pt::new(50.0 + 20.0 * a.cos() + rnd(), 50.0 + 20.0 * a.sin() + rnd())
    }).collect();
    let f = fit_one(pts, true);
    let n = f.nodes.as_ref().expect("curves");
    assert!(n.len() <= 8, "360 points → {} nodes", n.len());
    assert!(n.iter().all(|x| x.smooth), "a circle has no corners");
    let worst = f.pts.iter().map(|p| ((p.x - 50.0).hypot(p.y - 50.0) - 20.0).abs()).fold(0.0, f64::max);
    assert!(worst <= TOL + 0.012, "max radial error {worst}");
}

#[test]
fn square_keeps_sharp_corners_and_straight_edges() {
    let sq = vec![Pt::new(0.0, 0.0), Pt::new(20.0, 0.0), Pt::new(20.0, 20.0), Pt::new(0.0, 20.0)];
    let f = fit_one(sq.clone(), true);
    assert!(f.nodes.is_none(), "all-straight result stays a plain polygon");
    assert_eq!(nodes(&f), 4);
    assert!(hausdorff(&f.pts, &sq, true) < 1e-6);
}

#[test]
fn d_shape_has_two_corners_and_a_straight_side() {
    // semicircle r = 10 from (0,−10) round to (0,10), closed by the straight diameter
    let mut pts: Vec<Pt> = (0..=180).map(|i| {
        let a = (-90.0 + i as f64).to_radians();
        Pt::new(10.0 * a.cos(), 10.0 * a.sin())
    }).collect();
    pts.push(Pt::new(0.0, 0.0)); // a point on the straight side
    let f = fit_one(pts.clone(), true);
    let n = f.nodes.as_ref().expect("curves");
    assert!(n.len() <= 6, "{} nodes", n.len());
    let corners: Vec<&_> = n.iter().filter(|x| !x.smooth).collect();
    assert_eq!(corners.len(), 2, "corners at the two ends of the diameter: {n:?}");
    assert!(corners.iter().all(|c| c.x.abs() < 0.2 && (c.y.abs() - 10.0).abs() < 0.2));
    assert!(hausdorff(&f.pts, &pts, true) <= TOL + 0.01, "deviation {}", hausdorff(&f.pts, &pts, true));
}

#[test]
fn rounded_rectangle_gets_curved_corners_and_straight_sides() {
    // 40×20 with r = 5 corners, as a dense polyline (like an offset result)
    let mut pts = Vec::new();
    for (cx, cy, a0) in [(35.0, 5.0, -90.0), (35.0, 15.0, 0.0), (5.0, 15.0, 90.0), (5.0, 5.0, 180.0)] {
        for k in 0..=18 {
            let a = ((a0 + k as f64 * 5.0) as f64).to_radians();
            pts.push(Pt::new(cx + 5.0 * a.cos(), cy + 5.0 * a.sin()));
        }
    }
    let f = fit_one(pts.clone(), true);
    let n = f.nodes.as_ref().expect("curves");
    let straight = (0..n.len()).filter(|&i| n[i].out.is_none() && n[(i + 1) % n.len()].cin.is_none()).count();
    assert_eq!(straight, 4, "four straight sides: {n:?}");
    // ideal is 8 (4 straights + 4 arcs); joints near the straight/arc tangent
    // points cost a few extra nodes — still far fewer than the 76 input points
    assert!(n.len() <= 16, "{} nodes for 76 points", n.len());
    assert!(hausdorff(&f.pts, &pts, true) <= TOL + 0.01);
}

#[test]
fn open_wave_fits_within_tolerance() {
    let pts: Vec<Pt> = (0..=200).map(|i| {
        let x = i as f64 * 0.5;
        Pt::new(x, 5.0 * (x / 8.0).sin())
    }).collect();
    let f = fit_one(pts.clone(), false);
    assert!(!f.closed && nodes(&f) <= 20, "{} nodes", nodes(&f));
    assert!(f.pts[0].dist(pts[0]) < 1e-9 && f.pts[f.pts.len() - 1].dist(pts[200]) < 1e-9, "ends stay put");
    assert!(hausdorff(&f.pts, &pts, false) <= TOL + 0.01, "deviation {}", hausdorff(&f.pts, &pts, false));
}

#[test]
fn traced_bitmap_disc_becomes_a_clean_circle() {
    // a 20 mm disc rendered at 10 px/mm, traced, then fitted
    let (w, h) = (300, 300);
    let mut g = vec![1.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let (dx, dy) = (x as f64 + 0.5 - 150.0, y as f64 + 0.5 - 150.0);
            if dx.hypot(dy) <= 100.0 {
                g[y * w + x] = 0.0;
            }
        }
    }
    let traced = trace(&g, w, h, 0.5, 0.6, |x, y| Pt::new(x / 10.0, y / 10.0));
    assert_eq!(traced.len(), 1);
    let before = traced[0].pts.len();
    let f = fit_paths(&traced, FitOptions { tolerance: 0.1, corner_angle: 50.0 }).remove(0);
    let n = nodes(&f);
    assert!(n <= 12 && n * 4 < before, "{before} traced points → {n} nodes");
    assert!(f.nodes.as_ref().unwrap().iter().all(|x| x.smooth), "no false corners on a circle");
    // pixel edges limit accuracy to ~1 px (0.1 mm)
    let worst = f.pts.iter().map(|p| ((p.x - 15.0).hypot(p.y - 15.0) - 10.0).abs()).fold(0.0, f64::max);
    assert!(worst < 0.15, "radius error {worst}");
}

/// Letters of any size, drawn 1200 px high (at most 150 px per mm) and traced: a ring and a square corner come out as a
/// few smooth curves on the shape, not as the pixels' steps (pull request 138, and large text after it).
#[test]
fn traced_text_is_smooth_at_every_size() {
    for size in [3.0f64, 10.0, 50.0] {
        let d = (1200.0 / size).min(150.0);
        // a round stroke 0.7 of the text's size across, and a square beside it
        let (r, c) = (0.35 * size, 0.5 * size);
        let (q0, q1) = (1.0 * size, 1.4 * size);
        let (w, h) = ((1.6 * size * d) as usize, (size * d) as usize);
        let mut g = vec![1.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let (px, py) = ((x as f64 + 0.5) / d, (y as f64 + 0.5) / d);
                if (px - c).hypot(py - c) <= r || (px >= q0 && px <= q1 && py >= 0.3 * size && py <= 0.7 * size) {
                    g[y * w + x] = 0.0;
                }
            }
        }
        let traced = trace(&g, w, h, 0.5, 0.6, |x, y| Pt::new(x / d, y / d));
        let fitted = fit_paths(&traced, FitOptions { tolerance: 1.25 / d, corner_angle: 45.0 });
        assert_eq!(fitted.len(), 2);
        let (disc, square) = if fitted[0].pts[0].x < 0.9 * size { (&fitted[0], &fitted[1]) } else { (&fitted[1], &fitted[0]) };
        assert!(nodes(disc) <= 12, "{size} mm: {} nodes in a ring", nodes(disc));
        let worst = disc.pts.iter().map(|p| ((p.x - c).hypot(p.y - c) - r).abs()).fold(0.0, f64::max);
        assert!(worst < 2.0 / d, "{size} mm: {worst} mm off");
        assert_eq!(nodes(square), 4, "{size} mm: a square keeps its four corners");
    }
}
