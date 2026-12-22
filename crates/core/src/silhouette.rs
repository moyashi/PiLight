//! The outline frame (galvo lasers): the outer edge of every shape that burns, each traced by itself, where the box
//! frame draws one rectangle and the rubber band one loop stretched round it all. A circle frames as a circle and text as
//! its letters; what lies inside another shape is left out, as its edge says nothing about where the job goes (the
//! user, 2026-12-22).

use crate::geom::{path_bbox, rdp, rdp_closed, BBox};
use crate::machine::Machine;
use crate::model::{Doc, Item, LayerMode, Path, Pt};
use crate::plan::{in_work_area, point_in, turned_for_rotary, turns_for_rotary, WorkArea, CURVE_TOL};
use crate::raster::ImageStore;

/// One line the red dot follows, design mm; a closed shape comes back to its first point.
pub type Trace = Vec<(f64, f64)>;

/// Detail finer than this isn't seen in a frame, mm; coarser when the job has a lot of it.
const DETAIL: f64 = 0.05;
const COARSEST: f64 = 0.8;
/// Points a frame aims for: more make it slow and hard to see
const GOOD_POINTS: usize = 4000;
/// Past these the shapes can't be told apart in a frame, and it would take seconds a turn
const MAX_POINTS: usize = 20_000;
const MAX_SHAPES: usize = 1000;
/// Lines drawn piece by piece (a DXF's rectangle of four lines) that meet this closely are one shape, mm
const JOIN: f64 = 0.02;
/// Specks smaller than this are left out, mm
const SPECK: f64 = 0.05;

/// The shapes' outer edges, `moved` to where Start From puts the job (`Output::moved`), in an order with short ways
/// between them. Empty when nothing burns, or when there's too much to trace.
pub fn silhouette(doc: &Doc, machine: &Machine, images: &ImageStore, moved: [f64; 2]) -> Vec<Trace> {
    let traced = crate::picture_outline::resolve(doc, images);
    let doc = if turns_for_rotary(machine) { turned_for_rotary(&traced, machine.bed_h) } else { traced };
    let area = WorkArea::of(machine);
    let mut paths: Vec<Path> = Vec::new();
    for layer in doc.layers.iter().filter(|l| l.burns()) {
        for it in doc.items.iter().filter(|i| i.layer_id() == layer.id && in_work_area(i, machine)) {
            match it {
                Item::Vector(v) => paths.extend(v.paths.iter().map(|p| p.resolved(CURVE_TOL)).filter(|p| p.pts.len() >= 2 && (p.closed || layer.mode == LayerMode::Line))),
                Item::Image(im) if !im.mask.is_empty() => paths.extend(im.mask.iter().map(|p| p.resolved(CURVE_TOL))),
                // where the picture burns, not its white corners
                Item::Image(im) => match images.get(&im.image_id) {
                    Some(img) => paths.extend(crate::picture_outline::burn_outline(img, im)),
                    None => continue,
                },
            }
        }
    }
    let (paths, _) = crate::cleanup::join(&paths, JOIN);
    let (closed, open): (Vec<Path>, Vec<Path>) = paths.into_iter().partition(|p| p.closed && p.pts.len() >= 3);
    let edges = area.clip_fill(&crate::shapes::outer_edges(&closed)).0;
    let boxes: Vec<BBox> = edges.iter().map(path_bbox).collect();
    let within = |p: Pt| edges.iter().zip(&boxes).any(|(e, b)| p.x >= b.min_x && p.x <= b.max_x && p.y >= b.min_y && p.y <= b.max_y && point_in(&e.pts, p));
    let lines: Vec<Vec<Pt>> = open.iter().flat_map(|p| area.clip_line(&p.pts)).flat_map(|l| outside(&l, &within)).collect();

    let big = |b: BBox| (b.max_x - b.min_x).max(b.max_y - b.min_y) >= SPECK;
    let mut detail = DETAIL;
    loop {
        let shapes: Vec<(Vec<Pt>, bool)> = edges
            .iter()
            .filter(|e| big(path_bbox(e)))
            .map(|e| (rdp_closed(&e.pts, detail), true))
            .chain(lines.iter().filter(|l| big(path_bbox(&Path::new(l.to_vec(), false)))).map(|l| (rdp(l, detail), false)))
            .collect();
        let points: usize = shapes.iter().map(|s| s.0.len()).sum();
        if shapes.len() > MAX_SHAPES {
            return Vec::new();
        }
        if points <= GOOD_POINTS || detail >= COARSEST {
            return if points > MAX_POINTS { Vec::new() } else { in_turn(shapes, moved) };
        }
        detail *= 2.0;
    }
}

/// The stretches of a line that aren't inside a shape.
fn outside(line: &[Pt], within: &dyn Fn(Pt) -> bool) -> Vec<Vec<Pt>> {
    let mut out: Vec<Vec<Pt>> = Vec::new();
    let mut going = false;
    for w in line.windows(2) {
        let hidden = within(w[0]) && within(w[1]) && within(Pt::new((w[0].x + w[1].x) / 2.0, (w[0].y + w[1].y) / 2.0));
        if hidden {
            going = false;
            continue;
        }
        if !going {
            out.push(vec![w[0]]);
        }
        going = true;
        out.last_mut().unwrap().push(w[1]);
    }
    out
}

/// The shapes one after another, each begun at its point nearest the end of the last.
fn in_turn(mut left: Vec<(Vec<Pt>, bool)>, moved: [f64; 2]) -> Vec<Trace> {
    let mut out = Vec::with_capacity(left.len());
    let mut at: Option<Pt> = None;
    while !left.is_empty() {
        let (mut best, mut far) = ((0, 0), f64::INFINITY);
        if let Some(at) = at {
            for (i, (pts, closed)) in left.iter().enumerate() {
                for (k, p) in pts.iter().enumerate().filter(|(k, _)| *closed || *k == 0 || k + 1 == pts.len()) {
                    let d = p.dist(at);
                    if d < far {
                        (best, far) = ((i, k), d);
                    }
                }
            }
        }
        let (mut pts, closed) = left.swap_remove(best.0);
        if closed {
            pts.rotate_left(best.1);
            pts.push(pts[0]);
        } else if best.1 > 0 {
            pts.reverse();
        }
        at = pts.last().copied();
        out.push(pts.iter().map(|p| (p.x + moved[0], p.y + moved[1])).collect());
    }
    out
}
