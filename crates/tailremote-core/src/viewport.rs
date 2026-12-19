use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    #[inline]
    pub fn right(&self) -> f64 {
        self.left + self.width
    }

    #[inline]
    pub fn bottom(&self) -> f64 {
        self.top + self.height
    }

    #[inline]
    pub fn center(&self) -> Point {
        Point {
            x: self.left + self.width * 0.5,
            y: self.top + self.height * 0.5,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DisplayMode {
    LandscapeEdgeToEdge,
    PortraitZoomToRead,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct SavedZoom {
    pixel_ratio: f64,
    u: f64,
    v: f64,
    source_w: f64,
    source_h: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ViewportSnapshot {
    pub viewport: Option<Rect>,
    pub frame: Option<Rect>,
    pub scale: f64,
    pub max_scale: f64,
    pub is_zoomed: bool,
    pub keyboard_inset: f64,
    pub base_width: f64,
    pub base_height: f64,
    pub transform_css: String,
    pub display_mode: DisplayMode,
}

/// Exact Rust port of TailRemote `Pn` (`createZoom`) and `pointAt` (`web/input.js`).
#[derive(Debug, Clone)]
pub struct ViewportState {
    viewport: Option<Rect>,
    frame: Option<Rect>,
    base_w: f64,
    base_h: f64,
    saved_zoom: Option<SavedZoom>,
    scale: f64,
    max_scale: f64,
    dpr: f64,
    video_w: f64,
    video_h: f64,
    keyboard_inset: f64,
    keyboard_margin: f64,
    kb_shift_y: f64,
    kb_anchor_v: Option<f64>,
    kb_manual: bool,
    last_transform: String,
}

impl Default for ViewportState {
    fn default() -> Self {
        Self::new()
    }
}

impl ViewportState {
    pub fn new() -> Self {
        Self {
            viewport: None,
            frame: None,
            base_w: 0.0,
            base_h: 0.0,
            saved_zoom: None,
            scale: 1.0,
            max_scale: 1.0,
            dpr: 1.0,
            video_w: 0.0,
            video_h: 0.0,
            keyboard_inset: 0.0,
            keyboard_margin: 0.0,
            kb_shift_y: 0.0,
            kb_anchor_v: None,
            kb_manual: false,
            last_transform: String::new(),
        }
    }

    pub fn viewport(&self) -> Option<Rect> {
        self.viewport
    }

    pub fn frame(&self) -> Option<Rect> {
        self.frame
    }

    pub fn scale(&self) -> f64 {
        self.scale
    }

    pub fn max_scale(&self) -> f64 {
        self.max_scale
    }

    pub fn is_zoomed(&self) -> bool {
        self.scale > 1.0
    }

    pub fn keyboard_inset(&self) -> f64 {
        self.keyboard_inset
    }

    pub fn base_size(&self) -> (f64, f64) {
        (self.base_w, self.base_h)
    }

    pub fn transform_css(&self) -> &str {
        &self.last_transform
    }

    pub fn display_mode(&self) -> DisplayMode {
        match self.viewport {
            Some(vp) if vp.width > vp.height => DisplayMode::LandscapeEdgeToEdge,
            _ => DisplayMode::PortraitZoomToRead,
        }
    }

    pub fn snapshot(&self) -> ViewportSnapshot {
        ViewportSnapshot {
            viewport: self.viewport,
            frame: self.frame,
            scale: self.scale,
            max_scale: self.max_scale,
            is_zoomed: self.is_zoomed(),
            keyboard_inset: self.keyboard_inset,
            base_width: self.base_w,
            base_height: self.base_h,
            transform_css: self.last_transform.clone(),
            display_mode: self.display_mode(),
        }
    }

    #[inline]
    fn clamp_x(pos: f64, view_w: f64, frame_w: f64) -> f64 {
        if frame_w <= view_w {
            (view_w - frame_w) / 2.0
        } else {
            (view_w - frame_w).max(0.0_f64.min(pos))
        }
    }

    #[inline]
    fn clamp_y(pos: f64, view_h: f64, frame_h: f64, kb_inset: f64, kb_margin: f64) -> f64 {
        let l = if kb_inset > 0.0 {
            kb_inset + kb_margin
        } else {
            0.0
        };
        if frame_h <= view_h {
            let i = (view_h - frame_h) / 2.0;
            if l > 0.0 {
                (i - l).max(i.min(pos))
            } else {
                i
            }
        } else {
            (view_h - frame_h - l).max(0.0_f64.min(pos))
        }
    }

    fn apply_transform(&mut self, w: f64, d: f64, u: f64, anchor: Point) {
        let Some(vp) = self.viewport else {
            return;
        };
        self.scale = w.max(1.0).min(self.max_scale);
        let fw = self.base_w * self.scale;
        let fh = self.base_h * self.scale;
        let ne = Self::clamp_x(anchor.x - vp.left - d * fw, vp.width, fw);
        let se = Self::clamp_y(
            anchor.y - vp.top - u * fh,
            vp.height,
            fh,
            self.keyboard_inset,
            self.keyboard_margin,
        );
        let frame = Rect {
            left: vp.left + ne,
            top: vp.top + se,
            width: fw,
            height: fh,
        };
        self.frame = Some(frame);
        self.last_transform = format!("translate3d({ne}px,{se}px,0) scale({})", self.scale);

        if self.scale > 1.0 {
            let pe = vp.center();
            let xe = if self.keyboard_inset > 0.0 && !self.kb_manual {
                self.kb_shift_y
            } else {
                0.0
            };
            self.saved_zoom = Some(SavedZoom {
                pixel_ratio: frame.width / self.video_w * self.dpr,
                u: (pe.x - frame.left) / frame.width,
                v: (pe.y - (frame.top - xe)) / frame.height,
                source_w: self.video_w,
                source_h: self.video_h,
            });
        } else {
            self.saved_zoom = None;
        }
    }

    pub fn measure(&mut self, stage: Rect, video_w: f64, video_h: f64, dpr: f64) {
        if stage.width <= 0.0 || stage.height <= 0.0 || video_w <= 0.0 || video_h <= 0.0 {
            self.frame = None;
            self.scale = 1.0;
            self.max_scale = 1.0;
            self.last_transform.clear();
            return;
        }

        let mut u = 0.5;
        let mut v = 0.5;
        let mut pixel_ratio = 0.0;

        let shift_i = if self.keyboard_inset > 0.0 && !self.kb_manual {
            self.kb_shift_y
        } else {
            0.0
        };
        let prev_fh = self.frame.map(|f| f.height).unwrap_or(0.0);
        let ne = if prev_fh > 0.0 {
            shift_i / prev_fh
        } else {
            0.0
        };

        if let (Some(prev_vp), Some(prev_frame)) = (self.viewport, self.frame) {
            let center = prev_vp.center();
            u = (center.x - prev_frame.left) / prev_frame.width;
            v = (center.y - (prev_frame.top - shift_i)) / prev_frame.height;
            pixel_ratio = if self.scale > 1.0 {
                prev_frame.width / self.video_w * self.dpr
            } else {
                0.0
            };
        } else if let Some(saved) = self.saved_zoom {
            if (saved.source_w - video_w).abs() < f64::EPSILON
                && (saved.source_h - video_h).abs() < f64::EPSILON
            {
                u = saved.u;
                v = saved.v;
                pixel_ratio = saved.pixel_ratio;
            } else {
                self.saved_zoom = None;
            }
        }

        self.viewport = Some(stage);
        self.dpr = if dpr.is_finite() && dpr > 0.0 { dpr } else { 1.0 };
        self.video_w = video_w;
        self.video_h = video_h;

        let fit_scale = (stage.width / video_w).min(stage.height / video_h);
        self.max_scale = (2.0 / (fit_scale * self.dpr)).max(5.0);
        self.base_w = video_w * fit_scale;
        self.base_h = video_h * fit_scale;
        self.kb_shift_y = 0.0;

        let target_scale = if pixel_ratio != 0.0 {
            pixel_ratio / (fit_scale * self.dpr)
        } else {
            1.0
        };

        if self.keyboard_inset > 0.0 && !self.kb_manual && (self.kb_anchor_v.is_some() || ne != 0.0)
        {
            let xe = self.keyboard_inset;
            let de = self.keyboard_margin;
            self.keyboard_inset = 0.0;
            self.keyboard_margin = 0.0;
            let oe = target_scale.max(1.0).min(self.max_scale);
            let ke = self.base_h * oe;
            let q = stage.center();
            let ye = Self::clamp_y(q.y - stage.top - v * ke, stage.height, ke, 0.0, 0.0);
            self.keyboard_inset = xe;
            self.keyboard_margin = de;

            let mut we = ne * ke;
            if let Some(j) = self.kb_anchor_v {
                let b = stage.top + ye + j * ke;
                let m = stage.top + stage.height - self.keyboard_inset - self.keyboard_margin;
                we = if b > m { m - b } else { 0.0 };
            }
            let se = Self::clamp_y(
                ye + we,
                stage.height,
                ke,
                self.keyboard_inset,
                self.keyboard_margin,
            );
            self.kb_shift_y = se - ye;
            self.apply_transform(
                target_scale,
                u,
                0.0,
                Point {
                    x: q.x,
                    y: stage.top + se,
                },
            );
        } else {
            self.apply_transform(target_scale, u, v, stage.center());
        }
    }

    pub fn zoom_at(&mut self, requested_scale: f64, anchor: Point, target: Point) {
        let Some(frame) = self.frame else {
            return;
        };
        self.kb_shift_y = 0.0;
        self.kb_manual = self.keyboard_inset > 0.0;
        let u = (anchor.x - frame.left) / frame.width;
        let v = (anchor.y - frame.top) / frame.height;
        self.apply_transform(requested_scale, u, v, target);
    }

    pub fn pan_by(&mut self, dx: f64, dy: f64) {
        let Some(frame) = self.frame else {
            return;
        };
        if self.scale > 1.0 || self.keyboard_inset > 0.0 {
            self.kb_shift_y = 0.0;
            self.kb_manual = self.keyboard_inset > 0.0;
            self.apply_transform(
                self.scale,
                0.0,
                0.0,
                Point {
                    x: frame.left + dx,
                    y: frame.top + dy,
                },
            );
        }
    }

    pub fn set_keyboard_inset(
        &mut self,
        inset_px: f64,
        anchor_client_y: Option<f64>,
        margin_px: Option<f64>,
    ) {
        let l = if inset_px.is_finite() {
            inset_px.max(0.0)
        } else {
            0.0
        };
        let has_anchor = anchor_client_y.is_some_and(f64::is_finite);
        let default_margin = if has_anchor { 36.0 } else { 0.0 };
        let le = match margin_px {
            Some(m) if m.is_finite() => m.max(0.0),
            Some(_) => 0.0,
            None => default_margin,
        };
        let ne = self.keyboard_inset;
        if l == ne && (l == 0.0 || le == self.keyboard_margin) && anchor_client_y.is_none() {
            return;
        }
        self.keyboard_inset = l;
        self.keyboard_margin = if l > 0.0 { le } else { 0.0 };

        let (Some(vp), Some(frame)) = (self.viewport, self.frame) else {
            return;
        };

        let pe = frame.top - vp.top;
        let mut xe = frame.top;
        let mut de = pe - self.kb_shift_y;

        if l == 0.0 {
            if ne > 0.0 && self.kb_shift_y != 0.0 && !self.kb_manual {
                xe = frame.top - self.kb_shift_y;
            }
            self.kb_shift_y = 0.0;
            self.kb_anchor_v = None;
            self.kb_manual = false;
        } else {
            if ne == 0.0 {
                self.kb_shift_y = 0.0;
                self.kb_anchor_v = None;
                self.kb_manual = false;
                de = pe;
            }
            if !self.kb_manual {
                if let Some(d_y) = anchor_client_y.filter(|v| v.is_finite()) {
                    let ke = frame.top - self.kb_shift_y;
                    let q = d_y - self.kb_shift_y;
                    self.kb_anchor_v = if frame.height > 0.0 {
                        Some((q - ke) / frame.height)
                    } else {
                        None
                    };
                    let ye = vp.top + vp.height - l - le;
                    let we = if q > ye { ye - q } else { 0.0 };
                    xe = ke + we;
                }
            }
        }

        let oe = Self::clamp_y(
            xe - vp.top,
            vp.height,
            frame.height,
            self.keyboard_inset,
            self.keyboard_margin,
        );
        if (oe - pe).abs() > 0.5 {
            if l > 0.0 && !self.kb_manual {
                self.kb_shift_y = oe - de;
            }
            self.apply_transform(
                self.scale,
                0.0,
                0.0,
                Point {
                    x: frame.left,
                    y: vp.top + oe,
                },
            );
        }
    }

    /// Exact port of `pointAt` (`web/input.js:314`, `app.js:74228`).
    pub fn point_at(&self, client_x: f64, client_y: f64, crop: bool) -> Option<Point> {
        let frame = self.frame?;
        let vp = self.viewport?;
        Self::point_at_rects(vp, frame, client_x, client_y, crop)
    }

    pub fn point_at_rects(
        vp: Rect,
        frame: Rect,
        client_x: f64,
        client_y: f64,
        crop: bool,
    ) -> Option<Point> {
        if !crop {
            if client_x < vp.left
                || client_x >= vp.left + vp.width
                || client_y < vp.top
                || client_y >= vp.top + vp.height
            {
                return None;
            }
            if client_x < frame.left
                || client_x > frame.left + frame.width
                || client_y < frame.top
                || client_y > frame.top + frame.height
            {
                return None;
            }
        }
        let ex = (client_x - frame.left) / (frame.width - 1.0).max(1.0);
        let ey = (client_y - frame.top) / (frame.height - 1.0).max(1.0);
        Some(Point {
            x: ex.clamp(0.0, 1.0),
            y: ey.clamp(0.0, 1.0),
        })
    }
}
