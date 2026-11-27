use rust_decimal::{Decimal, RoundingStrategy};

/// Rounds a money amount to whole cents, half away from zero (4.725 -> 4.73), the way
/// shoppers expect and the way PostgreSQL's ROUND(x, 2) does. Line amounts are always in
/// cents, so a till never has to ask for, or give change of, a fraction of a cent.
pub fn cents(value: Decimal) -> Decimal {
    value.round_dp_with_strategy(2, RoundingStrategy::MidpointAwayFromZero)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn rounds_half_away_from_zero() {
        let c = |s: &str| cents(Decimal::from_str(s).unwrap()).to_string();
        assert_eq!(c("4.725"), "4.73");
        assert_eq!(c("4.7249"), "4.72");
        assert_eq!(c("0.825"), "0.83");
        assert_eq!(c("1.1"), "1.1");
        assert_eq!(c("-4.725"), "-4.73");
    }
}
