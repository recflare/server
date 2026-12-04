-- Presentation is saved with the curated list and applied by discovery.
CREATE TABLE IF NOT EXISTS curated_row_display (
  list_id INTEGER PRIMARY KEY,
  style TEXT NOT NULL CHECK(style IN ('standard','large','portrait','small','banner','scale100','fit4','fit5','fit6'))
);
