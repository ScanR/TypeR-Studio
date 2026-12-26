use super::*;
use serde_json::{Value as V, json};
fn set() -> V {
    json!({"name":"Préparatifs 📄","actions":[{"name":"Nettoyer","items":[
        {"event":"blur","descriptor":{"name":"🌊","classId":"GsnB","items":[
            ["Rds ",{"type":"UntF","unit":"#Pxl","value":-4.000000000000001}],
            ["abcd",{"type":"TEXT","value":"été","bare":["value"]}],
            ["Also",{"type":"comp","value":"-9223372036854775808"}],
            ["Rds ",{"type":"long","value":-5}],
            ["blob",{"type":"tdta","data":"007fff"}],
            ["bits",{"type":"doub","bits":"7ff8000000000bad"}],
            ["bool",{"type":"bool","value":true,"byte":207}],
            ["obj ",{"type":"obj ","refs":[{"classId":"Lyr ","form":"name","value":"Name🌏"},{"form":"Idnt","classId":"Dcmn","id":4294967294u32}]}]
        ]}}
    ]}]})
}
#[test]
fn short_actions_and_nested_descriptors() {
    let mut set = set();
    for version in [12, 16] {
        set["version"] = version.into();
        let data = write::encode(&set, Format::Actions).unwrap();
        for n in 0..data.len() {
            assert!(
                read::decode(&data[..n], Format::Actions).is_err(),
                "v{version}, read {n}"
            );
        }
        let decoded = read::decode(&data, Format::Actions).unwrap();
        let wire = serde_json::to_vec(&decoded).unwrap();
        let encoded =
            write::encode(&serde_json::from_slice(&wire).unwrap(), Format::Actions).unwrap();
        assert_eq!(encoded, data);
    }
    let mut child = json!({"type":"long","value":4});
    for _ in 0..DEPTH + 1 {
        child = json!({"type":"VlLs","values":[child]});
    }
    let mut descriptor = V::Null;
    descriptor["classId"] = "null".into();
    descriptor["items"] = json!([["key ", child]]);
    assert!(write::encode(&descriptor, Format::Descriptor).is_err());
}
#[test]
fn oversized_counts_are_rejected_before_allocation() {
    let mut bytes = write::encode(&set(), Format::Actions).unwrap();
    for i in 0..bytes.len() - 3 {
        let old: [u8; 4] = bytes[i..i + 4].try_into().unwrap();
        bytes[i..i + 4].fill(255);
        if let Ok(value) = read::decode(&bytes, Format::Actions) {
            let _ = write::encode(&value, Format::Actions);
        }
        bytes[i..i + 4].copy_from_slice(&old);
    }
    let junk = [255; 8];
    let mut faulty = vec![0, 0, 0, 16];
    faulty.extend(junk);
    assert!(read::decode(&faulty, Format::Palette).is_err());
    assert!(read::decode(&faulty, Format::Actions).is_err());
    assert!(read::decode(&junk, Format::Descriptor).is_err());
    assert!(read::decode(&junk, Format::Styles).is_err());
}
#[test]
fn style_pattern_assets_are_skipped_and_groups_survive() {
    let v = json!({"styles":[{"identity":{"classId":"null","items":[["Nm  ",{"type":"TEXT","value":"À plat"}]]},"style":{"classId":"Styl","items":[]}}],
        "tree":{"classId":"null","items":[["hierarchy",{"type":"VlLs","values":[{"type":"Objc","classId":"preset","items":[]}]}]]}});
    let flat = write::encode(&v, Format::Styles).unwrap();
    let mut varied = flat[..8].to_vec();
    varied.extend(257u32.to_be_bytes());
    varied.extend([82; 257]);
    varied.extend_from_slice(&flat[12..]);
    let cursor = std::io::Cursor::new(&varied);
    let parsed = from_file(cursor, varied.len() as u64, Format::Styles).unwrap();
    assert_eq!(read::decode(&varied, Format::Styles).unwrap(), parsed);
    assert_eq!(write::encode(&parsed, Format::Styles).unwrap(), flat);
}
