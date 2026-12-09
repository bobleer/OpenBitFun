//! Describes the app's UI sets for `nsh`: one JSON document on standard
//! output (nsh-core `ui::description`). A set `#[native_module]` split
//! is made both ways, and its parts kept only when it registers the same.

fn main() {
    println!(
        "{}",
        nsh_core::element::description::describe_split(
            &[set_app_openbitfun_mobile_native, set_app_nsh_extra],
            &[split_app_openbitfun_mobile_native, split_app_nsh_extra]
        )
    );
}

/// The UI set of the crate openbitfun-mobile-native: the entry `#[native_module("…")]` makes in it.
fn set_app_openbitfun_mobile_native() -> nsh_core::element::Registry {
    #[allow(unused_imports)]
    use app_openbitfun_mobile_native::*;
    __nsh_native_module() // the crate openbitfun-mobile-native (nsh.json "rust")
}

/// The UI set of the crate nsh-extra: the entry `#[native_module("…")]` makes in it.
fn set_app_nsh_extra() -> nsh_core::element::Registry {
    #[allow(unused_imports)]
    use app_nsh_extra::*;
    __nsh_native_module() // the crate nsh-extra (nsh.json "dependencies", from nsh)
}

// Without the entry: nsh's stand-in, which fails the build saying what to add.
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_module as __nsh_native_module;

/// The parts of the UI set of the crate openbitfun-mobile-native, if `#[native_module]` split it.
fn split_app_openbitfun_mobile_native() -> Option<nsh_core::element::description::Split> {
    #[allow(unused_imports)]
    use app_openbitfun_mobile_native::*;
    __nsh_native_module_split()
}

/// The parts of the UI set of the crate nsh-extra, if `#[native_module]` split it.
fn split_app_nsh_extra() -> Option<nsh_core::element::description::Split> {
    #[allow(unused_imports)]
    use app_nsh_extra::*;
    __nsh_native_module_split()
}

// Without the entry: not split.
#[allow(unused_imports)]
use nsh_core::element::__private::native_module_unsplit as __nsh_native_module_split;

// The features the app's programs share (`.nsh/rust/hack`).
use workspace_hack as _;
