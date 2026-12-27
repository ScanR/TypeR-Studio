use super::*;
fn layer(parent: u32, flags: u32, opacity: f64) -> Layer {
    Layer {
        parent,
        flags,
        opacity,
    }
}
fn build(nodes: &[Layer]) -> Tree {
    let mut t = Tree::default();
    t.input.push(Layer::default());
    t.input.extend_from_slice(nodes);
    assert!(t.build());
    t
}
#[test]
fn clipping_folders_and_action_indices() {
    let mut t = build(&[
        layer(0, BACKGROUND, 1.),
        layer(4, 0, 1.),
        layer(4, CLIPPING, 0.2),
        layer(6, FOLDER | CLOSED, 0.6),
        layer(6, CLIPPING, 0.4),
        layer(0, FOLDER | STYLED | HIDDEN, 0.5),
        layer(0, CLIPPING, 1.),
        layer(0, CLIPPING, 0.2),
    ]);
    assert_eq!(t.slots, [0, 0, 2, 3, 4, 5, 6, 7, 8]);
    assert_eq!(t.rows[2].depth, 2);
    assert_eq!(t.rows[2].above, 0.);
    assert_eq!(t.rows[2].inside, 1.);
    assert_eq!(t.rows[2].nearest, 4);
    assert_eq!(t.rows[2].outer, 6);
    assert!(t.rows[2].has(FOLDED) && t.rows[2].has(INVISIBLE));
    assert!(!t.rows[2].has(INSIDE_HIDDEN));
    assert!(t.rows[4].has(BASE));
    assert_eq!(t.rows[3].clip, 2);
    assert_eq!(t.rows[5].clip, 4);
    assert_eq!(t.rows[8].clip, 6);
    assert!(t.family(6));
    assert_eq!(t.result, [5, 6, 4, 5, 2, 3]);
    assert!(!t.family(0));
    assert!(!t.family(9));
}
#[test]
fn a_later_parent_does_not_change_action_order() {
    let mut t = build(&[
        layer(0, FOLDER, 0.5),
        layer(6, 0, 1.),
        layer(1, FOLDER | HIDDEN, 0.3),
        layer(3, 0, 0.8),
        layer(3, FOLDER, 0.5),
        layer(1, FOLDER, 0.5),
        layer(6, 0, 0.7),
        layer(5, 0, 0.6),
    ]);
    assert!(t.family(1));
    assert_eq!(t.result, [8, 1, 3, 4, 5, 6, 7, 8, 2]);
    assert_eq!(t.rows[7].above, 0.25);
    assert_eq!(t.rows[7].inside, 0.175);
    assert!(t.rows[8].has(INSIDE_HIDDEN));
    assert_eq!(t.slots, [0, 0, 4, 0, 8, 5, 3, 0, 2, 7, 6, 1]);
}
#[test]
fn no_recursion_on_long_folder_chains() {
    let n = 65536;
    let input = (0..n)
        .map(|k| layer(if k + 1 == n { 0 } else { k + 2 }, FOLDER, 1.))
        .collect::<Vec<_>>();
    let mut t = build(&input);
    assert_eq!(t.rows[1].depth, n - 1);
    assert_eq!(t.slots.len(), 2 * n as usize);
    assert!(t.family(n));
    assert_eq!(t.result[1], n);
    assert_eq!(t.result.last(), Some(&1));
}
#[test]
fn reject_invalid_indices_cycles_and_unfinished_snapshots() {
    for node in [
        layer(1, FOLDER, 1.),
        layer(2, FOLDER, 1.),
        layer(u32::MAX, 0, 1.),
        layer(0, 0, f64::NAN),
    ] {
        let mut t = Tree {
            input: vec![Layer::default(), node, layer(1, FOLDER, 1.)],
            ..Tree::default()
        };
        assert!(!t.build());
        assert!(!t.family(1));
    }
    assert!(layer_input(usize::MAX).is_null());
    assert!(layer_build().is_null());
    assert!(!layer_input(3).is_null());
    assert!(layer_family(1).is_null());
    assert!(!layer_build().is_null());
    assert!(!layer_family(1).is_null());
    assert!(layer_input(0).is_null());
    assert!(layer_family(1).is_null());
}
#[test]
fn clipping_follows_a_copied_sibling_block() {
    let mut t = build(&[
        layer(0, BACKGROUND, 1.),
        layer(5, 0, 1.),
        layer(5, CLIPPING, 1.),
        layer(5, CLIPPING, 1.),
        layer(0, FOLDER, 1.),
        layer(0, 0, 1.),
        layer(0, CLIPPING, 1.),
    ]);
    t.selected = vec![2, 3];
    assert!(t.reorder(6, 1, false));
    assert_eq!(t.result, [4, 0, 2, 2, 5, 2, 3, 1, 4, 5, 6, 7, 2, 3, 3, 3]);
    assert!(t.reorder(1, 0, false));
    assert_eq!(t.result, [1, 0, 2, 2, 5, 2, 3, 1, 4, 5, 6, 7, 2, 1, 3, 3]);
    t.selected = vec![2, 5, 4];
    assert!(t.reorder(3, 2, true));
    assert_eq!(t.result, [0; 5]);
    assert!(t.reorder(6, 0, true));
    assert_eq!(
        t.result,
        [
            5, 0, 1, 4, 7, 5, 1, 2, 3, 4, 5, 6, 7, 2, 0, 3, 0, 4, 0, 5, 1
        ]
    );
    t.selected = vec![1];
    assert!(t.reorder(5, 2, false));
    assert_eq!(t.result, [0; 5]);
    assert!(t.reorder(5, 2, true));
    assert_eq!(t.result, [4, 5, 1, 1, 7, 1, 1, 2, 3, 4, 5, 6, 7, 1, 1]);
}
#[test]
fn move_linked_layers_and_exclude_locks() {
    let mut t = build(&[
        layer(0, BACKGROUND, 1.),
        layer(5, 0, 1.),
        layer(5, CLIPPING, 1.),
        layer(5, 64, 1.),
        layer(0, FOLDER | 256, 1.),
        layer(0, CLIPPING, 1.),
        layer(0, 256, 1.),
        layer(0, CLIPPING, 1.),
    ]);
    t.selected = vec![7, 1, 2];
    assert!(t.expand(false));
    assert_eq!(t.result, [4, 7, 1, 2, 5]);
    assert!(t.expand(true));
    assert_eq!(t.result, [5, 7, 2, 3, 6, 8]);
    t.selected = vec![0];
    assert!(!t.expand(true));
    assert!(!t.reorder(4, 0, false));
    t.selected = vec![9];
    assert!(!t.expand(false));
    assert!(!t.reorder(3, 2, true));
    t.selected = vec![4];
    assert!(!t.reorder(9, 0, true));
    assert!(!t.reorder(1, 3, false));
    t.input[4].flags = u32::MAX;
    assert!(!t.expand(false));
}
