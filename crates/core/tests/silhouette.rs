//! The outline frame: the outer edge of each shape, where the job goes, and laser-off travel between shapes (the user,
//! 2026-12-22).
use pilight_core::machine::{self, Machine, Rotary, StartMode};
use pilight_core::model::*;
use pilight_core::raster::{GrayImage, ImageStore};
use pilight_core::silhouette::{silhouette, Trace};
use pilight_core::{generate, jcz};

fn preset(id: &str) -> Machine {
    machine::presets().into_iter().find(|m| m.id == id).unwrap()
}
fn galvo() -> Machine {
    preset("commarker-cox")
}
fn layer(id: &str, mode: LayerMode) -> Layer {
    Layer { id: id.into(), mode, speed: 500.0, interval: 0.5, overscan: 0.0, overscan_pct: None, ..Default::default() }
}
fn item(layer: &str, paths: Vec<Path>) -> Item {
    Item::Vector(VectorItem { id: "i".into(), layer_id: layer.into(), name: String::new(), paths })
}
fn rect(x: f64, y: f64, w: f64, h: f64) -> Path {
    Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)
}
fn circle(x: f64, y: f64, r: f64) -> Path {
    Path::new((0..360).map(|a| (a as f64).to_radians()).map(|a| Pt::new(x + r * a.cos(), y + r * a.sin())).collect(), true)
}
fn line(a: (f64, f64), b: (f64, f64)) -> Path {
    Path::new(vec![Pt::new(a.0, a.1), Pt::new(b.0, b.1)], false)
}
fn doc(layers: Vec<Layer>, items: Vec<Item>) -> Doc {
    Doc { layers, items, ..Default::default() }
}
fn plain(mode: LayerMode, paths: Vec<Path>) -> Doc {
    doc(vec![layer("a", mode)], vec![item("a", paths)])
}
fn shapes(d: &Doc, m: &Machine) -> Vec<Trace> {
    silhouette(d, m, &ImageStore::new(), [0.0; 2])
}
fn extent(t: &[(f64, f64)]) -> [f64; 4] {
    let f = |g: fn(f64, f64) -> f64, i: usize, s: f64| t.iter().map(|p| if i == 0 { p.0 } else { p.1 }).fold(s, g);
    [f(f64::min, 0, f64::MAX), f(f64::min, 1, f64::MAX), f(f64::max, 0, f64::MIN), f(f64::max, 1, f64::MIN)]
}
fn near(a: [f64; 4], b: [f64; 4], by: f64) {
    assert!(a.iter().zip(&b).all(|(a, b)| (a - b).abs() <= by), "{a:?} vs {b:?}");
}

#[test]
fn a_circle_frames_as_a_circle() {
    for mode in [LayerMode::Line, LayerMode::Fill] {
        let s = shapes(&plain(mode, vec![circle(50.0, 50.0, 10.0)]), &galvo());
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].first(), s[0].last(), "it comes back to where it began");
        assert!(s[0].len() > 20 && s[0].iter().all(|p| ((p.0 - 50.0).hypot(p.1 - 50.0) - 10.0).abs() < 0.06));
    }
}

#[test]
fn each_letter_by_itself_without_what_is_inside() {
    // an "O" and an "I", side by side, as one text object
    let text = vec![circle(20.0, 50.0, 8.0), circle(20.0, 50.0, 5.0), rect(40.0, 42.0, 3.0, 16.0)];
    let mut d = plain(LayerMode::Fill, text);
    let s = shapes(&d, &galvo());
    assert_eq!(s.len(), 2, "two letters, and not the hole of the O");
    // in a frame of its own (another object, another layer, whichever way round it's drawn) only the frame is left
    let mut back = rect(5.0, 35.0, 60.0, 30.0);
    back.pts.reverse();
    d.layers.push(layer("b", LayerMode::Line));
    d.items.push(item("b", vec![back]));
    let s = shapes(&d, &galvo());
    assert_eq!(s.len(), 1);
    near(extent(&s[0]), [5.0, 35.0, 65.0, 65.0], 0.01);
    // and with the frame's output off, the letters again
    d.layers[1].enabled = false;
    assert_eq!(shapes(&d, &galvo()).len(), 2);
    // shapes that overlap have one edge between them
    assert_eq!(shapes(&plain(LayerMode::Line, vec![rect(10.0, 10.0, 20.0, 20.0), rect(20.0, 20.0, 20.0, 20.0)]), &galvo()).len(), 1);
    // a shape in the hole of a ring of shapes that touch
    let ring = vec![rect(10.0, 10.0, 40.0, 6.0), rect(10.0, 44.0, 40.0, 6.0), rect(10.0, 12.0, 6.0, 36.0), rect(44.0, 12.0, 6.0, 36.0), circle(30.0, 30.0, 4.0)];
    let items = ring.into_iter().map(|p| item("a", vec![p])).collect();
    assert_eq!(shapes(&doc(vec![layer("a", LayerMode::Line)], items), &galvo()).len(), 1);
}

#[test]
fn single_lines_count_where_they_burn() {
    let m = galvo();
    let z = line((10.0, 10.0), (60.0, 10.0));
    let s = shapes(&plain(LayerMode::Line, vec![z.clone()]), &m);
    assert_eq!(s, vec![vec![(10.0, 10.0), (60.0, 10.0)]]);
    assert!(shapes(&plain(LayerMode::Fill, vec![z.clone()]), &m).is_empty(), "nothing is filled in a line");
    // inside a shape it isn't traced; four lines that meet are a shape too
    let sides = [((5.0, 5.0), (70.0, 5.0)), ((70.0, 5.0), (70.0, 40.0)), ((5.0, 40.0), (70.0, 40.0)), ((5.0, 40.0), (5.0, 5.0))];
    let mut all: Vec<Path> = sides.iter().map(|&(a, b)| line(a, b)).collect();
    all.push(z);
    let s = shapes(&plain(LayerMode::Line, all), &m);
    assert_eq!(s.len(), 1);
    near(extent(&s[0]), [5.0, 5.0, 70.0, 40.0], 0.01);
}

#[test]
fn stays_on_the_work_area() {
    let m = galvo();
    let d = plain(LayerMode::Line, vec![rect(m.bed_w - 10.0, 20.0, 40.0, 10.0), line((-20.0, 60.0), (30.0, 60.0)), rect(m.bed_w + 5.0, 5.0, 10.0, 10.0)]);
    let s = shapes(&d, &m);
    assert_eq!(s.len(), 2);
    assert!(s.iter().flatten().all(|p| p.0 > -0.01 && p.0 < m.bed_w + 0.01), "{s:?}");
}

#[test]
fn a_picture_frames_where_it_burns() {
    let n = 200;
    let disc = (0..n * n).map(|i| if ((i % n) as f64 - 100.0).hypot((i / n) as f64 - 100.0) < 80.0 { 0.0 } else { 1.0 }).collect();
    let mut st = ImageStore::new();
    st.insert("p".into(), GrayImage { w: n, h: n, data: disc });
    let pic = serde_json::from_value(serde_json::json!({"kind": "image", "id": "p", "layerId": "a", "imageId": "p", "x": 20.0, "y": 20.0, "w": 40.0, "h": 40.0})).unwrap();
    let s = silhouette(&doc(vec![layer("a", LayerMode::Image)], vec![pic]), &galvo(), &st, [0.0; 2]);
    assert_eq!(s.len(), 1);
    near(extent(&s[0]), [24.0, 24.0, 56.0, 56.0], 0.4);
    assert!(s[0].iter().all(|p| ((p.0 - 40.0).hypot(p.1 - 40.0) - 16.0).abs() < 0.4), "round, not the picture's square");
}

/// Wherever the job goes (Start From, a rotary lying either way), its silhouette goes too: the same extent as what burns.
#[test]
fn goes_where_the_job_goes() {
    let st = ImageStore::new();
    let d = plain(LayerMode::Line, vec![rect(20.0, 30.0, 12.0, 6.0), rect(50.0, 40.0, 5.0, 9.0)]);
    for mode in [StartMode::Absolute, StartMode::User] {
        for (on, front_to_back) in [(false, false), (true, false), (true, true)] {
            for anchor in [0, 4, 6] {
                let mut m = galvo();
                m.start_from.mode = mode;
                (m.start_from.user_x, m.start_from.user_y, m.start_from.anchor) = (70.0, 75.0, anchor);
                m.rotary = Rotary { enabled: on, front_to_back, ..m.rotary };
                let out = generate(&d, &m, &st).unwrap();
                let s = silhouette(&d, &m, &st, out.moved);
                assert_eq!(s.len(), 2);
                let hull: Vec<(f64, f64)> = out.hull.iter().map(|p| (p[0], p[1])).collect();
                near(extent(&s.concat()), extent(&hull), 0.02);
            }
        }
    }
}

#[test]
fn a_job_of_too_many_shapes_is_left_to_the_rubber_band() {
    let dots = |n: usize| plain(LayerMode::Line, (0..n * n).map(|i| rect(5.0 + (i % n) as f64 * 1.5, 5.0 + (i / n) as f64 * 1.5, 0.5, 0.5)).collect());
    assert_eq!(shapes(&dots(20), &galvo()).len(), 400);
    assert!(shapes(&dots(40), &galvo()).is_empty());
    // a lot of detail is traced coarser
    let wavy = |i: usize| Path::new((0..2000).map(|a| (a as f64 / 2000.0 * std::f64::consts::TAU, a % 2)).map(|(a, o)| Pt::new(15.0 + i as f64 * 20.0 + (6.0 + o as f64 * 0.3) * a.cos(), 20.0 + 6.0 * a.sin())).collect(), true);
    let s = shapes(&plain(LayerMode::Line, (0..4).map(wavy).collect()), &galvo());
    assert!(s.len() == 4 && s.iter().map(|t| t.len()).sum::<usize>() <= 4000);
}

fn two() -> Vec<Trace> {
    vec![vec![(20.0, 20.0), (30.0, 20.0), (30.0, 30.0), (20.0, 20.0)], vec![(60.0, 60.0), (70.0, 60.0), (60.0, 60.0)]]
}

#[test]
fn an_ezcad_card_hurries_between_shapes() {
    let mut m = galvo();
    (m.galvo.frame_speed, m.galvo.jump_speed) = (1000.0, 4000.0);
    let run = |s: &[Trace], m: &Machine| {
        let mut l = jcz::Lists { cmds: vec![], us: vec![] };
        jcz::frame_loops(&mut l, s, m, (jcz::CENTRE, jcz::CENTRE), 1);
        l
    };
    let l = run(&two(), &m);
    let op = |c: &[u8]| u16::from_le_bytes([c[0], c[1]]);
    let ops: Vec<u16> = l.cmds.iter().map(|c| op(&c[..])).collect();
    let (s, j) = (0x8006, 0x8001);
    assert_eq!(ops, [s, j, j, s, j, j, j, s, j, s, j, j], "only jumps (laser off; a long one in two) and their speed");
    let word = |i: usize| u16::from_le_bytes([l.cmds[i][2], l.cmds[i][3]]);
    assert!(word(0) > word(3) && word(7) == word(0) && word(9) == word(3), "fast there, then the frame's own speed");
    // one shape, or a jump speed no faster: as always
    assert!(run(&two()[..1], &m).cmds.iter().all(|c| op(&c[..]) == j));
    m.galvo.jump_speed = 500.0;
    assert!(run(&two(), &m).cmds.iter().all(|c| op(&c[..]) == j));
}

#[test]
fn a_bsl_card_goes_from_shape_to_shape_and_back() {
    let mut m = galvo();
    (m.galvo.frame_speed, m.galvo.jump_speed) = (1000.0, 4000.0);
    let time = |s: &[Trace], n| pilight_core::bsl::encode_frame(s, &m, n).moves_us.iter().map(|&t| t as f64).sum::<f64>();
    let along: f64 = two().iter().map(|s| time(&[s.clone()], 1)).sum();
    let between = 2.0 * 40.0_f64.hypot(40.0) / 4000.0 * 1e6;
    let all = time(&two(), 1);
    assert!((all - along - between).abs() < 2_000.0, "{all} vs {along} + {between}");
    assert!((time(&two(), 3) - 3.0 * all).abs() < 1.0);
}

#[test]
fn xtool_frames_travel_with_the_laser_off() {
    let f2 = pilight_core::xtool_gs::gs_frame_gcode(&two(), &preset("xtool-f2ultra"));
    let moves: Vec<&str> = f2.lines().filter(|l| l.starts_with("G0X") || l.starts_with("G1X")).collect();
    assert_eq!(moves.len(), 7);
    let kinds: Vec<&str> = moves.iter().map(|l| &l[..2]).collect();
    assert_eq!(kinds, ["G0", "G1", "G1", "G1", "G0", "G1", "G1"]);
    assert!(moves[4] == "G0X60Y60" && moves[5].starts_with("G1X70Y60S"), "{moves:?}");
}
