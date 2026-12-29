use super::*;
fn open(store: &Store) -> String {
    store.open().unwrap()["epoch"].as_str().unwrap().to_owned()
}
fn write(store: &Store, epoch: &str, bytes: &[u8]) -> String {
    store
        .put(epoch, bytes, false)
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}
fn commit(
    store: &Store,
    epoch: &str,
    uid: &str,
    rev: Option<&str>,
    keys: &[&str],
    data: &[u8],
) -> Result<String> {
    let h = json!({"name":"A","rev":"","uid":uid,"blocks":keys,"at":0});
    let header = serde_json::to_vec(&h)?;
    let mut packet = (header.len() as u32).to_le_bytes().to_vec();
    packet.extend(header);
    packet.extend(data);
    let args = json!({"epoch":epoch,"uid":uid,"rev":rev});
    let Output::Json(out) = store.request("commit", &args, &packet)? else {
        panic!()
    };
    Ok(out.as_str().unwrap().into())
}

#[test]
fn the_previous_head_survives_partial_commits_and_a_crash() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let a = write(&store, &epoch, &[1; 7000]);
    let first = commit(&store, &epoch, "one-test", None, &[&a], b"first").unwrap();
    let b = write(&store, &epoch, &[2; 9000]);
    let c = write(&store, &epoch, &[3; 100]);
    fs::remove_file(store.block(&c)).unwrap();
    assert!(commit(&store, &epoch, "one-test", Some(&first), &[&b, &c], b"bad").is_err());
    assert!(commit(&store, &epoch, "one-test", None, &[&b], b"stale").is_err());
    store.reset();
    let current = open(&store);
    assert!(!store.block(&b).exists());
    assert!(
        commit(
            &store,
            &epoch,
            "one-test",
            Some(&first),
            &[],
            b"stale writer"
        )
        .is_err()
    );
    let args = json!({"epoch":current,"uid":"one-test","rev":first});
    let Output::Bytes(data) = store.request("get", &args, &[]).unwrap() else {
        panic!()
    };
    assert_eq!(data, b"first");
    assert_eq!(store.read_block(&a).unwrap(), vec![1; 7000]);
    let next = commit(&store, &current, "one-test", Some(&first), &[], b"next").unwrap();
    assert!(!store.block(&a).exists());
    assert!(store.request("forget", &args, &[]).is_err());
    assert!(store.request("get", &args, &[]).is_err());
    store
        .replace(&current, "one-test", Some(&next), None)
        .unwrap();
    assert_eq!(store.open().unwrap()["records"], json!([]));
}

#[test]
fn shared_blocks_live_until_the_last_page_closes() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let a = write(&store, &epoch, &[3; 8000]);
    let b = write(&store, &epoch, &[4; 9000]);
    let one = commit(&store, &epoch, "one-doc", None, &[&a, &b, &a], b"1").unwrap();
    let two = commit(&store, &epoch, "two-doc", None, &[&a], b"2").unwrap();
    store.reset();
    let epoch = open(&store);
    store.replace(&epoch, "one-doc", Some(&one), None).unwrap();
    assert_eq!(store.read_block(&a).unwrap(), vec![3; 8000]);
    assert!(!store.block(&b).exists());
    store.replace(&epoch, "two-doc", Some(&two), None).unwrap();
    assert!(!store.block(&a).exists());
}

#[test]
fn corrupt_records_do_not_trigger_purge_or_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let data = [19; 64000];
    let key = write(&store, &epoch, &data);
    let rev = commit(&store, &epoch, "one-doc", None, &[&key], b"hello").unwrap();
    let packet = fs::read(store.page("one-doc")).unwrap();
    for end in 0..packet.len() {
        assert!(parse("one-doc", &packet[..end]).is_err());
    }
    let mut bad = packet.clone();
    for i in 0..packet.len() {
        bad[i] ^= 31;
        assert!(parse("one-doc", &bad).is_err());
        bad[i] ^= 31;
    }
    fs::write(store.block(&key), pack(&[8; 64000], false)).unwrap();
    assert!(store.read_block(&key).is_err());
    assert_eq!(write(&store, &epoch, &data), key);
    assert_eq!(store.read_block(&key).unwrap(), data);
    fs::write(store.page("one-doc"), &packet[..44]).unwrap();
    store.reset();
    let epoch = open(&store);
    assert_eq!(store.open().unwrap()["lost"], json!(["one-doc"]));
    assert!(store.replace(&epoch, "one-doc", Some(&rev), None).is_err());
    assert!(commit(&store, &epoch, "one-doc", None, &[], b"bad").is_err());
    assert!(store.block(&key).is_file());
    assert!(commit(&store, &epoch, "../abc-doc", None, &[], b"bad").is_err());
    assert!(store.read_block("../../bad").is_err());
    assert!(commit(&store, &epoch, "other-doc", None, &["../bad.bin"], b"bad").is_err());
}
#[cfg(unix)]
#[test]
fn links_are_never_followed_out_of_the_profile() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let outside = temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, &store.root).unwrap();
    assert!(store.open().is_err());
    fs::remove_file(&store.root).unwrap();
    let epoch = open(&store);
    let key = write(&store, &epoch, b"example");
    let other = outside.join("shared");
    fs::rename(store.block(&key), &other).unwrap();
    std::os::unix::fs::symlink(&other, store.block(&key)).unwrap();
    assert!(store.read_block(&key).is_err());
    assert!(commit(&store, &epoch, "link-doc", None, &[&key], b"bad").is_err());
}

#[test]
fn a_damaged_block_never_supersedes_a_readable_page() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let first = write(&store, &epoch, b"previous pixels");
    let uid = "repair-test";
    let rev = commit(&store, &epoch, uid, None, &[&first], b"old").unwrap();
    let original = fs::read(store.page(uid)).unwrap();
    // A raw block exposes every bit. DEFLATE can ignore padding at the end.
    let pixels = [7; 237];
    let key = write(&store, &epoch, &pixels);
    let file = store.block(&key);
    let good = fs::read(&file).unwrap();
    let mut broken = good.clone();
    *broken.last_mut().unwrap() ^= 0x40;
    assert_ne!(unpack(&broken, CHUNK).unwrap(), pixels);
    let previous = fs::metadata(&file).unwrap();
    let before = previous.modified().unwrap();
    fs::rename(&file, temp.path().join("old-block")).unwrap();
    fs::write(&file, broken).unwrap();
    let output = fs::File::options().write(true).open(&file).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTimesExt;
        output
            .set_times(
                fs::FileTimes::new()
                    .set_modified(before)
                    .set_created(previous.created().unwrap()),
            )
            .unwrap();
    }
    #[cfg(not(windows))]
    output.set_modified(before).unwrap();
    drop(output);
    assert!(commit(&store, &epoch, uid, Some(&rev), &[&key], b"bad").is_err());
    assert_eq!(fs::read(store.page(uid)).unwrap(), original);
    assert_eq!(store.read_block(&first).unwrap(), b"previous pixels");
    assert_eq!(write(&store, &epoch, &pixels), key);
    let updated = commit(&store, &epoch, uid, Some(&rev), &[&key], b"new").unwrap();
    let second = fs::read(store.page(uid)).unwrap();
    assert_eq!(store.read_block(&key).unwrap(), pixels);
    fs::write(&file, &good[..good.len() - 1]).unwrap();
    assert!(commit(&store, &epoch, uid, Some(&updated), &[&key], b"short").is_err());
    store.reset();
    let epoch = open(&store);
    assert!(commit(&store, &epoch, uid, Some(&updated), &[&key], b"cold").is_err());
    assert_eq!(fs::read(store.page(uid)).unwrap(), second);
    fs::write(&file, good).unwrap();
    let repaired = commit(&store, &epoch, uid, Some(&updated), &[&key], b"valid").unwrap();
    assert_ne!(repaired, updated);
    assert_eq!(store.read_block(&key).unwrap(), pixels);
}

#[test]
fn closing_many_tabs_checks_each_revision_before_releasing_any_shared_blocks() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let common = write(&store, &epoch, &[71; 9998]);
    let first = write(&store, &epoch, &[95; 8196]);
    let one = commit(&store, &epoch, "one-doc", None, &[&common, &first], b"1").unwrap();
    let two = commit(&store, &epoch, "two-doc", None, &[&common], b"2").unwrap();
    let three = commit(&store, &epoch, "three-doc", None, &[&common], b"3").unwrap();
    let valid = json!({"uid":"one-doc","rev":one});
    let pages = vec![
        valid.clone(),
        json!({"uid":"two-doc","rev":"stale"}),
        json!({"uid":"three-doc","rev":three}),
        valid.clone(),
        json!({"uid":"../two-doc","rev":two}),
        json!({"uid":"two-doc"}),
    ];
    assert!(store.forget_many("old-editor", &pages).is_err());
    assert!(store.forget_many(&epoch, &vec![valid; 65]).is_err());
    assert!(store.forget_many(&epoch, &[]).is_err());
    assert_eq!(
        store.open().unwrap()["records"].as_array().unwrap().len(),
        3
    );
    assert_eq!(
        store.forget_many(&epoch, &pages).unwrap(),
        json!([true, false, true, false, false, false])
    );
    assert!(!store.block(&first).exists());
    assert_eq!(store.read_block(&common).unwrap(), vec![71; 9998]);
    store.reset();
    let now = open(&store);
    assert_eq!(
        store.open().unwrap()["records"],
        json!([{"uid":"two-doc","rev":two,"at":0,"name":"A"}])
    );
    let pages = [json!({"uid":"two-doc","rev":two})];
    let Output::Json(out) = store
        .request("forget-many", &json!({"epoch":now,"pages":pages}), &[])
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(out, json!([true]));
    assert!(!store.block(&common).exists());
    assert_eq!(store.open().unwrap()["records"], json!([]));
}

#[test]
fn a_failed_page_deletion_keeps_its_blocks_and_allows_its_neighbours_to_close() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let block = write(&store, &epoch, &[81; 7000]);
    let mut pages = Vec::new();
    for uid in ["west-page", "middle-page", "east-page"] {
        let rev = commit(&store, &epoch, uid, None, &[&block], uid.as_bytes()).unwrap();
        pages.push(json!({"uid":uid,"rev":rev}));
    }
    let file = store.page("middle-page");
    let moved = temp.path().join("reserved");
    fs::rename(&file, &moved).unwrap();
    assert_eq!(
        store.forget_many(&epoch, &pages).unwrap(),
        json!([true, false, true])
    );
    assert_eq!(store.read_block(&block).unwrap(), vec![81; 7000]);
    fs::rename(&moved, &file).unwrap();
    store.reset();
    let epoch = open(&store);
    assert_eq!(
        store.open().unwrap()["records"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        store.forget_many(&epoch, &pages).unwrap(),
        json!([false, true, false])
    );
    assert!(!store.block(&block).exists());
}

fn batch_record(uid: &str, rev: Option<&str>, blocks: &[&str], data: &[u8]) -> (Value, Vec<u8>) {
    let head = json!({"uid":uid,"name":uid,"rev":"","blocks":blocks,"at":0});
    let header = serde_json::to_vec(&head).unwrap();
    let mut packet = (header.len() as u32).to_le_bytes().to_vec();
    packet.extend(header);
    packet.extend(data);
    (json!({"uid":uid,"rev":rev,"bytes":packet.len()}), packet)
}

#[test]
fn validate_the_whole_frame_before_publishing_the_first_page() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let (a, bytes) = batch_record("first-page", None, &[], b"keep");
    let (b, tail) = batch_record("second-page", None, &[], b"last");
    let good = [bytes.as_slice(), tail.as_slice()].concat();
    let batch = |epoch: &str, pages: Value, data: &[u8]| {
        store.request("commit-many", &json!({"epoch":epoch,"pages":pages}), data)
    };
    assert!(batch("wrong", json!([a, b]), &good).is_err());
    assert!(batch(&epoch, json!([a, b]), &good[..good.len() - 1]).is_err());
    assert!(batch(&epoch, json!([a]), &good).is_err());
    assert!(
        batch(
            &epoch,
            json!([a, b]),
            &[bytes.clone(), bytes.clone()].concat()
        )
        .is_err()
    );
    assert!(
        batch(
            &epoch,
            json!([a, a]),
            &[bytes.clone(), bytes.clone()].concat()
        )
        .is_err()
    );
    assert!(batch(&epoch, json!([]), &[]).is_err());
    assert!(
        batch(
            &epoch,
            json!([a,{"uid":"broken-id","bytes":u64::MAX}]),
            &good
        )
        .is_err()
    );
    let mut broken = good.clone();
    broken[bytes.len()..bytes.len() + 4].fill(0xff);
    assert!(batch(&epoch, json!([a, b]), &broken).is_err());
    assert!(!store.page("first-page").exists());
    assert_eq!(store.open().unwrap()["records"], json!([]));
    let out = batch(&epoch, json!([a, b]), &good).unwrap();
    let Output::Json(out) = out else { panic!() };
    assert_eq!(out.as_array().unwrap().len(), 2);
    assert!(out[0].is_string() && out[1].is_string() && out[0] != out[1]);
}

#[test]
fn grouped_edits_move_references_without_ever_dropping_the_last_block() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::new(temp.path());
    let epoch = open(&store);
    let common = write(&store, &epoch, &[12; 8888]);
    let retiring = write(&store, &epoch, b"previous page");
    let one = commit(
        &store,
        &epoch,
        "one-doc",
        None,
        &[&common, &retiring],
        b"old",
    )
    .unwrap();
    let stale = commit(&store, &epoch, "two-doc", None, &[], b"untouched").unwrap();
    let old = fs::read(store.page("two-doc")).unwrap();
    let fresh = write(&store, &epoch, b"very new");
    let broken = write(&store, &epoch, b"bad");
    fs::write(store.block(&broken), b"invalid").unwrap();
    let items = [
        batch_record("one-doc", Some(&one), &[&fresh], b"new"),
        batch_record("two-doc", Some("stale"), &[], b"no"),
        batch_record("third-page", None, &[&broken], b"no"),
        batch_record("last-page", None, &[&fresh, &common, &common], b"shared"),
    ];
    let (pages, data): (Vec<_>, Vec<_>) = items.into_iter().unzip();
    let Output::Json(revs) = store
        .request(
            "commit-many",
            &json!({"epoch":epoch,"pages":pages}),
            &data.concat(),
        )
        .unwrap()
    else {
        panic!()
    };
    assert!(revs[0].is_string() && revs[0] != one && revs[3].is_string());
    assert!(revs[1].is_null() && revs[2].is_null());
    assert_eq!(fs::read(store.page("two-doc")).unwrap(), old);
    assert!(!store.page("third-page").exists());
    assert!(!store.block(&retiring).exists());
    assert_eq!(store.read_block(&common).unwrap(), vec![12; 8888]);
    assert_eq!(store.read_block(&fresh).unwrap(), b"very new");
    store.reset();
    let epoch = open(&store);
    for (uid, rev, expected) in [
        ("one-doc", &revs[0], &b"new"[..]),
        ("two-doc", &json!(stale), b"untouched"),
        ("last-page", &revs[3], b"shared"),
    ] {
        let Output::Bytes(body) = store
            .request("get", &json!({"uid":uid,"epoch":epoch,"rev":rev}), &[])
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(body, expected);
    }
    assert_eq!(
        store.open().unwrap()["records"].as_array().unwrap().len(),
        3
    );
    assert_eq!(store.state.lock().unwrap().counts[&common], 1);
    assert_eq!(store.state.lock().unwrap().counts[&fresh], 2);
}
