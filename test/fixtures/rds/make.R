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

# What R names, times and counts in ways of its own
groups <- factor(rep(c(2, 3, 1), each = 2), levels = c(2, 3, 1))
at <- function(x, tz = "UTC") as.POSIXct(x, origin = "1970-01-01", tz = tz)
saveRDS(list(
  missing_name = setNames(c(20, 30), c(NA, "")), twice = setNames(c(1, 2, 3), c("a", "a", "a.1")), unnamed = unname(cars),
  ranges = tapply(c(10, 11, 20, 21, 30, 31), groups, range),
  part = data.frame(t = at(c(0.5, 86400.2))), named = setNames(at(c(0, 1)), c("a", "b")), never = as.Date(Inf), word = factor("Inf"),
  cells = data.frame(x = I(list(list(), 1))), ties = data.frame(h = hms::hms(c(1.1234565, -1.1234565))),
  steps = as.numeric(1:3), zero = as.difftime(-0, units = "days"), tokyo = at(0, "Asia/Tokyo")
), "own_ways.rds")
saveRDS(by(data.frame(y = c(10, 11, 20, 21, 30, 31), groups), groups, identity), "by.rds")
# Of zones that aren't what their names say, or are another's
saveRDS(list(offset = data.frame(t = at(0, "+05:30")), ist = data.frame(t = at(0, "IST")), delhi = data.frame(t = at(0, "Asia/Kolkata"))), "zones.rds")
# In a few bytes, more than fits in memory
wide <- 1:300000000
dim(wide) <- c(1, length(wide))
saveRDS(list(wide = wide, none = matrix(numeric(), 0, 3e8), cell = data.frame(x = I(list(1:300000000))), cars = cars), "vast.rds")
many <- factor(rep(1L, 20000), labels = strrep("a", 1000000))
wide <- data.frame(id = 1L)
wide[[strrep("a", 1000000)]] <- matrix(0L, 1, 90000)
ones <- 1L
dim(ones) <- rep(1L, 100000)
saveRDS(data.frame(x = factor(rep(strrep("a", 100000), 90000))), "vast_level.rds")
saveRDS(table(seq_along(many), many), "vast_names.rds")
saveRDS(wide, "vast_columns.rds")
saveRDS(ones, "vast_dims.rds")
saveRDS(data.frame(x = I(list(factor(rep(1L, 60000), labels = strrep("a", 10000))))), "vast_cell.rds")
deep <- 1:2000000
dim(deep) <- c(2000000L, rep(1L, 31))
saveRDS(deep, "vast_depth.rds")
saveRDS(as.POSIXct(as.numeric(1:700000), tz = "UTC"), "many_times.rds")
saveRDS(as.numeric(1:7900000), "vast_numbers.rds")
saveRDS(list(bad = data.frame(long = I(rep(list(factor(rep(1L, 200), labels = strrep("x", 10000))), 20))), good = data.frame(group = I(list(c("a", "b"))))), "sibling.rds")
tags <- as.pairlist(rep(list(1L), 200000))
names(tags) <- rep(strrep("a", 9000), length(tags))
saveRDS(tags, "vast_tags.rds")
left <- data.frame(only_r = complex())
left$wide <- matrix(0L, 0, 90000)
saveRDS(rep(list(left), 30), "vast_left.rds")
saveRDS(as.numeric(1:500000), "many_numbers.rds")
saveRDS(structure(rep(c(NA_integer_, 0L), 650000), class = "Date"), "many_missing.rds")
saveRDS(list(a = data.frame(a = 1), b = raw(1)), "beside_raw.rds")
saveRDS(list(a = structure(list(1), class = "lm"), b = raw(1)), "model_raw.rds")
