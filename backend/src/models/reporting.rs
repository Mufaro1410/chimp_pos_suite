use chrono::NaiveDate;
use serde::Deserialize;

#[derive(Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct ReportQuery {
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub interval: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub location_id: Option<i64>,
    pub variant_id: Option<i64>,
    pub supplier_id: Option<i64>,
    pub status: Option<String>,
    pub threshold: Option<String>,
    pub payment_method: Option<String>,
    /// The branches the report covers (`None` = every branch): `location_id` if given, otherwise the
    /// branches the user works at. Set by the handler, never from the query string.
    #[serde(skip)]
    pub branches: Option<Vec<i64>>,
    /// The user works at every branch, so things not tied to a branch (purchase orders) are theirs too.
    #[serde(skip)]
    pub every_branch: bool,
}
