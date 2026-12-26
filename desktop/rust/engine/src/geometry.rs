use std::ops::{Add, Mul, Sub};
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Point(pub f64, pub f64);
impl Add for Point {
    type Output = Point;
    fn add(self, b: Self) -> Self {
        Self(self.0 + b.0, self.1 + b.1)
    }
}
impl Sub for Point {
    type Output = Point;
    fn sub(self, b: Self) -> Self {
        Self(self.0 - b.0, self.1 - b.1)
    }
}
impl Mul<f64> for Point {
    type Output = Point;
    fn mul(self, v: f64) -> Self {
        Self(self.0 * v, self.1 * v)
    }
}
impl Point {
    pub(crate) fn len(self) -> f64 {
        self.0.hypot(self.1)
    }
    pub(crate) fn cross(self, b: Self) -> f64 {
        self.0 * b.1 - self.1 * b.0
    }
    pub(crate) fn dot(self, b: Self) -> f64 {
        self.0 * b.0 + self.1 * b.1
    }
    pub(crate) fn div(self, n: f64) -> Self {
        Self(self.0 / n, self.1 / n)
    }
}
