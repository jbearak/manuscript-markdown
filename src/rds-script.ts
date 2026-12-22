// The R script that writes an .rds file's values as JSON (see
// rds-convert.ts). Rscript runs it from a file with three arguments: the
// .rds file, the file to write, and the most bytes to write. It ends with
// status 0 and the JSON written, or with status 3 and, in its place, why
// it couldn't.
//
// The JSON is jsonlite::write_json(readRDS(file), digits = NA,
// auto_unbox = TRUE)'s, so the keys are those of the recipe in
// docs/values.md, but that:
// - a named vector is an object by its names, not an array, and so is a
//   table() by its categories, which jsonlite stops at;
// - a missing value is null, never the text "NA", and an infinite one
//   is "Inf" in a data frame too, whose cell jsonlite leaves out;
// - an object jsonlite stops at, as a model, is the data frame
//   broom::tidy() gives of it;
// - a function, environment, call or formula is left out.
//
// broom reads many models with the methods of the package that made them,
// as summary(), and where that package isn't loaded R quietly uses those of
// lm or glm instead, whose standard errors are other numbers: MASS::glm.nb's
// for one. So each installed package with methods for the model's own
// classes is loaded first, found by the methods packages register, and a
// class no package knows is an error. broom.mixed and other packages with a
// tidy() of their own are found the same way.
export const RDS_SCRIPT = String.raw`
options(warn = -1)
# Text is read and written as UTF-8, where VS Code starts R with no locale
if (!isTRUE(l10n_info()[["UTF-8"]])) for (locale in c("C.UTF-8", "en_US.UTF-8")) {
  if (nzchar(suppressWarnings(Sys.setlocale("LC_CTYPE", locale)))) break
}

args <- commandArgs(trailingOnly = TRUE)
input <- args[[1]]
output <- args[[2]]
most <- as.numeric(args[[3]])

write_text <- function(text) {
  con <- file(output, "wb")
  on.exit(close(con))
  writeBin(charToRaw(enc2utf8(text)), con)
}
tell <- function(message) {
  write_text(trimws(gsub("[[:space:]]+", " ", message)))
  quit(save = "no", status = 3)
}
# An error whose message is written for the reader
fail <- function(...) stop(structure(class = c("told", "error", "condition"), list(message = paste0(...), call = NULL)))
has <- function(package) suppressMessages(requireNamespace(package, quietly = TRUE))
install <- function(package) paste0("Install it in R: install.packages(\"", package, "\"). Then, in VS Code, run Developer: Reload Window. R looked in ", paste(.libPaths(), collapse = " and "), ".")
place <- function(at) if (length(at)) paste0("Its ", paste(at, collapse = "."), " is") else "It is"
quoted <- function(cl) paste0("\"", cl, "\"", collapse = ", ")

# How many values were written, and how many objects left out
kept <- 0
left <- 0

# A vector or matrix without the classes jsonlite doesn't know
atom <- function(x) {
  keep <- attributes(x)[intersect(names(attributes(x)), c("names", "dim", "dimnames"))]
  if (inherits(x, "POSIXlt")) return(as.POSIXct(x))
  if (inherits(x, c("Date", "POSIXct", "integer64"))) return(x)
  if (is.factor(x)) x <- as.character(x)
  else if (inherits(x, "difftime")) {
    if (inherits(x, "hms")) has("hms")
    text <- trimws(format(x, digits = 15))
    text[is.na(x)] <- NA
    x <- text
  } else if (is.complex(x)) x <- as.character(x)
  attributes(x) <- keep
  x
}

# Whether it has an infinite number, which is written as text, "Inf", as
# jsonlite writes it but where NA is null
infinite <- function(x) is.numeric(x) && !inherits(x, "integer64") && any(is.infinite(x))
cells <- function(x) lapply(as.vector(x), function(one) if (is.infinite(one)) as.character(one) else one)
# A matrix of such numbers as a list of its rows
rows <- function(x) {
  d <- dim(x)
  if (length(d) < 2) return(cells(x))
  flat <- matrix(as.vector(x), d[1])
  lapply(seq_len(d[1]), function(i) rows(array(flat[i, ], d[-1])))
}

# A vector as an object by its names
vector_of <- function(x) {
  x <- atom(x)
  named <- !is.null(names(x)) && any(nzchar(names(x)), na.rm = TRUE)
  if (!named || !is.null(dim(x))) return(if (infinite(x)) rows(x) else x)
  cl <- if (inherits(x, "integer64")) class(x)
  out <- lapply(seq_along(x), function(i) {
    one <- x[i]
    names(one) <- NULL
    if (!is.null(cl)) class(one) <- cl
    if (infinite(one)) as.character(one) else one
  })
  names(out) <- names(x)
  out
}

# A table()'s counts by their categories, a dimension at a time
counts <- function(x) {
  if (length(dim(x)) < 2) {
    out <- cells(x)
    names(out) <- names(x)
  } else {
    out <- lapply(asplit(x, 1), counts)
    names(out) <- dimnames(x)[[1]]
  }
  names(out)[is.na(names(out))] <- "NA"
  out
}

frame <- function(x, at) {
  keep <- attributes(x)[c("names", "row.names")]
  out <- lapply(seq_along(x), function(i) {
    column <- .subset2(x, i)
    here <- c(at, names(x)[i])
    if (is.data.frame(column)) frame(column, here)
    else if (is.list(column) && !inherits(column, "POSIXlt")) lapply(unclass(column), plain, at = here)
    else {
      column <- atom(column)
      if (infinite(column)) rows(column) else column
    }
  })
  attributes(out) <- c(keep, class = "data.frame")
  out
}

plain <- function(x, at = character()) {
  if (is.null(x)) return(NULL)
  if (is.function(x) || is.environment(x) || is.language(x) || typeof(x) == "externalptr") {
    left <<- left + 1
    return(NULL)
  }
  # Not mice's pooled estimates, a list that says it's a data frame
  if (is.data.frame(x) && !is.null(attr(x, "row.names"))) {
    kept <<- kept + 1
    return(frame(x, at))
  }
  if (inherits(x, "numeric_version")) x <- as.character(x)
  if (is.atomic(x) && !isS4(x) || inherits(x, "POSIXlt")) {
    kept <<- kept + 1
    if (inherits(x, "table") && length(dim(x)) && length(dimnames(x)) && !any(vapply(dimnames(x), is.null, NA))) return(counts(unclass(x)))
    return(vector_of(x))
  }
  if (is.pairlist(x)) x <- as.list(x)
  if (is.list(x) && (!is.object(x) || inherits(x, "list"))) {
    x <- unclass(x)
    out <- lapply(seq_along(x), function(i) {
      name <- names(x)[i]
      plain(x[[i]], c(at, if (is.null(name) || is.na(name) || !nzchar(name)) i - 1 else name))
    })
    names(out) <- names(x)
    return(out)
  }
  kept <<- kept + 1
  tidied(x, at)
}

generics <- c("print", "summary", "coef", "vcov")
# Whether R's own packages have methods for the class
own <- function(cl) any(vapply(c("stats", "base"), function(package) {
  any(vapply(paste0(generics, ".", cl), exists, NA, envir = asNamespace(package), inherits = FALSE))
}, NA))
# The installed packages with methods for the classes, and whether one has
# more than a tidy()
packages_of <- function(cl) {
  found <- character()
  known <- FALSE
  for (lib in .libPaths()) for (package in list.files(lib)) {
    info <- file.path(lib, package, "Meta", "nsInfo.rds")
    methods <- if (file.exists(info)) tryCatch(readRDS(info)[["S3methods"]], error = function(e) NULL)
    if (!length(methods)) next
    generic <- sub("^.*::", "", methods[, 1])
    ours <- methods[, 2] %in% cl & generic %in% c(generics, "tidy")
    if (!any(ours)) next
    found <- c(found, package)
    if (any(generic[ours] != "tidy")) known <- TRUE
  }
  list(names = unique(found), known = known)
}
# As a list of models asks for the same classes over and over
looked <- list()

# The classes, of the models people save most, that broom.mixed reads
mixed_models <- c("merMod", "lmerMod", "glmerMod", "nlmerMod", "lmerModLmerTest", "lme", "nlme", "glmmTMB", "brmsfit", "stanreg", "stanfit", "MCMCglmm")

# The data frame broom::tidy() gives of a model or a test, with confidence
# intervals where it can
tidied <- function(x, at) {
  cl <- class(x)
  if (!has("broom")) fail(place(at), " of class ", quoted(cl), ", which is read with the broom package, and R doesn't have it. ", install("broom"))
  known <- FALSE
  from <- attr(cl, "package")
  if (isS4(x) && !is.null(from) && from != ".GlobalEnv") {
    if (!has(from)) fail(place(at), " of class ", quoted(cl), ", from the ", from, " package, and R doesn't have it. ", install(from))
    known <- TRUE
  }
  classes <- if (isS4(x)) methods::is(x) else cl
  theirs <- classes[!vapply(classes, own, NA)]
  if (length(theirs)) {
    asked <- paste(theirs, collapse = " ")
    if (is.null(looked[[asked]])) looked[[asked]] <<- packages_of(theirs)
    packages <- looked[[asked]]
    for (package in packages[["names"]]) has(package)
    known <- known || packages[["known"]]
  }
  instead <- " Save a data frame or a list of the numbers the text needs instead, or write them as JSON: jsonlite::write_json(results, \"results.json\", digits = NA, auto_unbox = TRUE)."
  method <- any(vapply(classes, function(one) !is.null(utils::getS3method("tidy", one, optional = TRUE, envir = asNamespace("broom"))), NA))
  if (!method) {
    mixed <- if (any(classes %in% mixed_models) && !has("broom.mixed")) paste0(" The broom.mixed package has one. ", install("broom.mixed"))
    fail(place(at), " of class ", quoted(cl), ", which broom has no tidy() method for.", mixed, instead)
  }
  # Of a class of R's own, as "TukeyHSD", what follows it doesn't matter
  first <- which(vapply(classes, own, NA, USE.NAMES = FALSE))[1]
  if (!known && !identical(first, 1L) && length(theirs)) fail(place(at), " of class ", quoted(classes[seq_len(if (is.na(first)) length(classes) else first - 1)]), ", which no package R has here knows, so its numbers may be read wrong. Install the package that made it.", instead)
  table <- suppressWarnings(suppressMessages(tryCatch(broom::tidy(x, conf.int = TRUE), error = function(e) {
    tryCatch(broom::tidy(x), error = function(e) fail(place(at), " of class ", quoted(cl), ", and broom::tidy() stopped: ", conditionMessage(e), ".", instead))
  })))
  frame(as.data.frame(table), at)
}

# A saved promise, of TRUE, which an R before 4.4.0 gives back, and runs the
# code of as it's looked at, and one with that fixed (CVE-2024-27322), as a
# Linux distribution's older R may be, stops at. So R is asked, not its number
promise <- as.raw(c(0x58, 0x0a, 0, 0, 0, 2, 0, 4, 3, 0, 0, 2, 3, 0, 0, 0, 0, 5, 0, 0, 0, 10, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0xfe))
runs_saved_code <- tryCatch({ unserialize(promise); TRUE }, error = function(e) FALSE)

tryCatch({
  if (runs_saved_code) fail("Your R, ", getRversion(), ", can run code hidden in an .rds file just by opening it (CVE-2024-27322), so it wasn't used. Update R to 4.4.0 or later.")
  if (!has("jsonlite")) fail("R doesn't have the jsonlite package. ", install("jsonlite"))
  object <- tryCatch(readRDS(input), error = function(e) fail("R can't open it as an .rds file: ", conditionMessage(e), "."))
  values <- plain(object)
  if (kept == 0) fail(if (left) "It holds nothing but functions, environments, calls or formulas, which aren't values." else "It holds no values.")
  json <- jsonlite::toJSON(values, digits = NA, auto_unbox = TRUE, na = "null")
  size <- nchar(json, "bytes")
  if (size > most) fail("Its values are ", ceiling(size / 1048576), " MB as JSON, and a values file can be up to ", most / 1048576, " MB. Save only what the text needs.")
  write_text(json)
}, told = function(e) tell(conditionMessage(e)), error = function(e) tell(paste0("R stopped: ", conditionMessage(e), ".")))
`;
