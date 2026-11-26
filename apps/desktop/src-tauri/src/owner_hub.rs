// Which hub the owner's own "open the hub" opens: the tray's hub item and a second launch
// (#1279). One hub at a time, in one place: the scene's hub screen while the console is on, the
// plain hub window otherwise (windows.rs, open_hub).

/// What the owner's open brings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OwnerHub {
    /// The scene's hub on the hub screen, on the console's monitor, as the console's "Open the
    /// hub" opens it (ADR-0031).
    Screen,
    /// The plain hub window, or the open one brought forward: the way back while the scene is
    /// off or core is down (ADR-0030, decision 10).
    Plain,
}

/// The page the console's "Open the hub" enters (apps/ui/src/scene/Console.tsx, HUB_PAGE).
pub const PAGE: &str = "portals";

/// The hub screen while the scene is on and core is up; the plain hub when the scene is off (it
/// fell back, or has not opened yet), core is down, or a plain hub is open already (it is brought
/// forward, never a second hub beside it).
pub fn choose(scene_on: bool, core_up: bool, plain_open: bool) -> OwnerHub {
    if scene_on && core_up && !plain_open {
        OwnerHub::Screen
    } else {
        OwnerHub::Plain
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_the_scene_on_and_core_up_the_owner_gets_the_hub_screen() {
        assert_eq!(choose(true, true, false), OwnerHub::Screen);
        assert_eq!(PAGE, "portals");
    }

    #[test]
    fn with_the_scene_off_or_core_down_the_plain_hub_opens_as_before() {
        assert_eq!(choose(false, true, false), OwnerHub::Plain);
        assert_eq!(choose(true, false, false), OwnerHub::Plain);
        assert_eq!(choose(false, false, false), OwnerHub::Plain);
        // A plain hub already open is brought forward: never a second hub beside it.
        assert_eq!(choose(true, true, true), OwnerHub::Plain);
    }
}
