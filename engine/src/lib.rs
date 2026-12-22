//! Showstopper's show engine in Rust: the colours of every bulb at every moment. It is a line-for-line port of
//! show.py's rendering and gives exactly the same colours (tools/engine_check.py and tools/fxbench.py --engine rust
//! prove it). Python's own number rules live in `py`; everything else follows show.py's names.
pub mod analysis;
pub mod fx;
pub mod geom;
pub mod py;
pub mod render;

pub use fx::{effects_json, Music};
pub use geom::{area_of, lane_of, show_lights, show_views, Geometry};
pub use render::{blend_frames, effect_previews, fade_weight, frame_hex, loop_fade, render, render_looped, Frame, Raw};
