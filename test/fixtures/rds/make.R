# Writes the .rds fixtures of src/rds-read.test.ts beside this script:
#   Rscript test/fixtures/rds/make.R
# Then have R write what it reads in each:
#   bun scripts/rds-parity.ts --write test/fixtures/rds
# Every value is synthetic. Needs haven, hms and bit64.
file <- sub("--file=", "", grep("--file=", commandArgs(), value = TRUE))
setwd(dirname(normalizePath(file)))

columns <- data.frame(
  term = c("age", "sex", NA), estimate = c(1/3, -2.5e-20, NaN), n = c(1L, NA, 1250L), ok = c(TRUE, NA, FALSE),
  group = factor(c("b", NA, "a")), day = as.Date(c("2024-02-29", NA, "1950-01-31")),
  at = as.POSIXct(c(1709301600.5, NA, 0), origin = "1970-01-01", tz = "America/New_York"),
  midnight = as.POSIXct(c("2024-03-01", "2024-03-02", NA), tz = "UTC"),
  gap = as.difftime(c(1.5, NA, 10.25), units = "hours"), clock = hms::hms(c(3661.25, NA, -60)),
  id = bit64::as.integer64(c("9007199254740993", NA, "-5")),
  answer = haven::labelled(c(1, 3, NA), c(Yes = 1, No = 2), label = "Did you answer?")
)
columns$bounds <- matrix(c(0.5, Inf, -Inf, NA, 2, 3), 3, dimnames = list(NULL, c("low", "high")))
columns$several <- I(list(1:2, "x", NULL))
columns$inner <- data.frame(u = 1:3)
saveRDS(columns, "columns.rds")

cars <- data.frame(mpg = c(21, 22.8), cyl = c(6, 4), row.names = c("Mazda RX4", "Datsun 710"))
saveRDS(list(
  age = list(estimate = 41.237, ci = c(39.8, 42.61)), n = 1250L, who = "é \"q\"\n", none = NULL, list(1, 2),
  coef = c(wt = -5.25, hp = 2, 3), huge = c(1e15, 1e-5, 100000, 0.1 + 0.2), inf = c(1, Inf), one = Inf, missing = NA,
  counts = table(g = c("x", "y", "y"), h = c("m", "m", "f")), single = table(c("x", "y", "y")), share = prop.table(table(c(NA, "y"), useNA = "always")),
  grid = matrix(c(1.5, NA, 3, Inf), 2, dimnames = list(c("r1", "r2"), c("a", "b"))), plain = matrix(1:6, 2), cube = array(1:8, c(2, 2, 2)),
  cars = cars, empty = cars[0, ], more = list(cars, `2` = cars), f = function(x) x, y ~ x
), "lists.rds")
fit <- lm(mpg ~ wt, data.frame(mpg = c(21, 22.8, 21.4, 18.7), wt = c(2.6, 2.3, 3.2, 3.4)))
saveRDS(list(cars = cars, fit = fit, n = 5), "beside.rds")
saveRDS(fit, "model.rds")
saveRDS(function(x) x, "function.rds")
