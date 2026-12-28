// The R script that writes an .rds file's values, or its tables, as JSON
// (see rds-convert.ts). Rscript runs it from a file with five arguments: the
// .rds file, the file to write, the most bytes to write, "values" or
// "tables", and the most cells a table may have. It ends with status 0 and
// the JSON written, or with status 3 and, in its place, why it couldn't.
//
// The tables are those an embed can name, as RdsTables in rds-tables.ts,
// which says how each is shown, and the status is 4 where one has an error
// that a package may mend. They're apart from the values as those lose
// a table's shape: the order of columns named by years, two columns of one
// name, and the columns of a table with no rows. A table that can't be read
// has its error in its place, so the others in its list still show.
//
// The values' JSON is jsonlite::write_json(readRDS(file), digits = NA,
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
wants_tables <- identical(args[4], "tables")
most_cells <- if (wants_tables) as.numeric(args[[5]])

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
    # Not "hms()", as hms shows none
    text <- if (length(x)) trimws(format(x, digits = 15)) else character()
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
packages_of <- function(cl, wanted = c(generics, "tidy")) {
  found <- character()
  known <- FALSE
  for (lib in .libPaths()) for (package in list.files(lib)) {
    info <- file.path(lib, package, "Meta", "nsInfo.rds")
    methods <- if (file.exists(info)) tryCatch(readRDS(info)[["S3methods"]], error = function(e) NULL)
    if (!length(methods)) next
    generic <- sub("^.*::", "", methods[, 1])
    ours <- methods[, 2] %in% cl & generic %in% wanted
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
  instead <- if (wants_tables) " Save a data frame of what the table shows instead." else " Save a data frame or a list of the numbers the text needs instead, or write them as JSON: jsonlite::write_json(results, \"results.json\", digits = NA, auto_unbox = TRUE)."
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
  if (wants_tables) as.data.frame(table) else frame(as.data.frame(table), at)
}

# --- The tables an embed can name

# R's 64-bit integers, whose digits only bit64 reads
digits_of <- function(x, name) {
  if (!has("bit64")) fail("Its column \"", name, "\" holds 64-bit integers, which are read with the bit64 package, and R doesn't have it. ", install("bit64"))
  as.character(x)
}

# Classes whose numbers or text are shown as those of a column with none
plain_classes <- c("AsIs", "integer", "double", "numeric", "character", "logical", "list", "factor", "ordered", "table", "noquote", "summaryDefault", "labelled", "haven_labelled", "haven_labelled_spss", "vctrs_vctr", "vctrs_list_of", "integer64", "Date", "IDate", "POSIXct", "POSIXlt", "POSIXt", "difftime", "hms")
# The text its class shows a column as, where it has a format() of its own,
# as a month's of zoo's or a period's of lubridate's, whose numbers alone say
# something else, or NULL. The package that has it is loaded first.
shown_as <- function(x, name) {
  classes <- setdiff(oldClass(x), plain_classes)
  if (!length(classes)) return(NULL)
  from <- attr(class(x), "package")
  if (isS4(x) && !is.null(from) && from != ".GlobalEnv") {
    if (!has(from)) fail("Its column \"", name, "\" is of class ", quoted(classes), ", from the ", from, " package, and R doesn't have it. ", install(from))
  } else {
    known <- function() any(vapply(classes, function(one) !is.null(utils::getS3method("format", one, optional = TRUE)), NA))
    if (!known()) {
      asked <- paste(c("format", classes), collapse = " ")
      if (is.null(looked[[asked]])) looked[[asked]] <<- packages_of(classes, "format")
      for (package in looked[[asked]][["names"]]) has(package)
    }
    if (!known()) return(if (inherits(x, "numeric_version")) as.character(x))
  }
  out <- trimws(as.character(format(x)))
  if (length(out) != length(x)) fail("Its column \"", name, "\" is of class ", quoted(classes), ", which a table can't show.")
  # But not one that says something, as 7? of a time whose event isn't known
  out[is.na(x) & grepl("^(<?NA|$)", out)] <- NA
  out
}

# Numbers in a cell of several, to 7 digits, but never as 1e+05
short <- function(x) vapply(x, function(one) if (is.na(one) && !is.nan(one)) NA_character_ else format(one, digits = 7, scientific = if (is.finite(one) && abs(one) >= 1e-5 && abs(one) < 1e15) FALSE else NA), "")

# A table's column as text, its numbers in full, and those that a label is
# shown for, as haven reads Stata's and SPSS's, in "labels"
column_of <- function(x, name) {
  type <- "text"
  labels <- NULL
  shown <- shown_as(x, name)
  if (!is.null(shown)) values <- shown
  else if (inherits(x, "integer64")) {
    values <- digits_of(x, name)
    type <- "number"
  } else if (inherits(x, c("Date", "POSIXt"))) values <- format(x)
  else if (is.numeric(x) && !inherits(x, "difftime")) {
    values <- sprintf("%.17g", as.double(unclass(x)))
    type <- "number"
  } else values <- as.character(atom(x))
  known <- attr(x, "labels", exact = TRUE)
  if (inherits(x, "haven_labelled") && !is.null(names(known))) {
    labels <- names(known)[match(as.vector(unclass(x)), as.vector(unclass(known)))]
    labels[is.na(x)] <- NA
  }
  out <- list(name = jsonlite::unbox(name), type = jsonlite::unbox(type), values = unname(values))
  if (any(!is.na(labels))) out[["labels"]] <- unname(labels)
  out
}

# A list's items as a column: numbers where each is one, else their text
items_of <- function(x, name) {
  x <- lapply(unclass(x), function(one) if (length(one)) one else NA)
  if (!all(vapply(x, is.atomic, NA))) fail("Its column \"", name, "\" holds data frames, lists or other objects, which a table can't show.")
  if (all(lengths(x) == 1) && all(vapply(x, function(one) is.numeric(one) && !is.object(one) || is.logical(one) && is.na(one), NA))) return(as.double(unlist(x)))
  vapply(x, function(one) {
    text <- shown_as(one, name)
    if (is.null(text)) text <- if (inherits(one, "integer64")) digits_of(one, name) else if (is.numeric(one)) short(unclass(one)) else as.character(atom(one))
    if (length(text) == 1 && is.na(text)) NA_character_ else paste(text, collapse = ", ")
  }, "")
}

# The columns, each its name and its vector, of a data frame or a matrix, and
# of any that is itself a column, as aggregate() makes, by both names
columns_of <- function(x, within = NULL) {
  named <- function(name, i) {
    name <- if (is.null(name)) as.character(i) else if (is.na(name)) "NA" else name
    if (is.null(within)) name else paste0(within, ".", name)
  }
  if (length(dim(x)) > 2) fail("Its column \"", within, "\" is an array of ", length(dim(x)), " dimensions, which a table can't show.")
  if (is.data.frame(x)) return(unlist(lapply(seq_along(x), function(i) {
    one <- .subset2(x, i)
    name <- named(names(x)[i], i)
    if (!is.data.frame(one) && length(dim(one)) < 2) return(list(list(name = name, x = one)))
    # One text a row, as survival shows its times, whose format() needs them whole
    whole <- if (!is.data.frame(one)) tryCatch(shown_as(one, name), error = function(e) NULL)
    if (length(whole) == nrow(one) && !is.null(whole)) list(list(name = name, x = whole)) else columns_of(one, name)
  }), recursive = FALSE))
  n <- nrow(x)
  all <- if (is.factor(x)) as.character(x) else as.vector(unclass(x))
  lapply(seq_len(ncol(x)), function(j) {
    one <- all[(j - 1) * n + seq_len(n)]
    if (!inherits(x, "table") && !is.factor(x) && !length(setdiff(oldClass(x), plain_classes))) oldClass(one) <- oldClass(x)
    list(name = named(colnames(x)[j], j), x = one)
  })
}

table_of <- function(x) {
  head <- TRUE
  corner <- ""
  if (is.data.frame(x)) {
    n <- length(attr(x, "row.names"))
    rows <- attr(x, "row.names")
    # Not those R numbers itself
    if (!is.character(rows) || identical(rows, as.character(seq_len(n)))) rows <- NULL
  } else {
    if (inherits(x, "ftable")) x <- as.matrix(x)
    # A table() of one variable, as as.data.frame() has it
    if (length(dim(x)) == 1) x <- array(as.vector(unclass(x)), c(length(x), 1), stats::setNames(list(names(x), "Freq"), c(names(dimnames(x)), "")[c(1, 2)]))
    n <- nrow(x)
    rows <- rownames(x)
    head <- !is.null(colnames(x))
    corner <- names(dimnames(x))[1]
    if (is.null(corner) || is.na(corner)) corner <- ""
  }
  columns <- columns_of(x)
  if (!length(columns)) fail("It has no columns.")
  size <- n * (length(columns) + !is.null(rows))
  if (size > most_cells) fail("It has ", format(size, big.mark = ",", scientific = FALSE), " cells, and an embedded table can have up to ", format(most_cells, big.mark = ",", scientific = FALSE), ". Save only the rows and columns the paper shows.")
  columns <- lapply(columns, function(one) {
    x <- one$x
    if (is.list(x) && !inherits(x, "POSIXlt")) {
      shown <- shown_as(x, one$name)
      x <- if (is.null(shown)) items_of(x, one$name) else shown
    }
    column_of(x, one$name)
  })
  if (!is.null(rows)) columns <- c(list(column_of(rows, corner)), columns)
  list(header = jsonlite::unbox(head), rows = jsonlite::unbox(n), columns = columns)
}

# Whether a table's error may be gone once R has another package
retry <- FALSE

# Each table in x, by its names in lists, joined with dots as the values'
# keys are, and its place in the file's own list, from 1
tables_of <- function(x) {
  found <- list()
  # "numbered" says that a list has no name for it, or a list it's in, only its place
  add <- function(at, place, numbered, make, other = FALSE) {
    # Named by whoever asks for it, so its message doesn't
    made <- tryCatch(make(), told = function(e) list(error = jsonlite::unbox(conditionMessage(e))), error = function(e) list(error = jsonlite::unbox(paste0("R stopped: ", conditionMessage(e), "."))))
    if (!other && !is.null(made[["error"]])) retry <<- TRUE
    found[[length(found) + 1]] <<- c(list(name = jsonlite::unbox(paste(at, collapse = "."))), if (length(at) < 2) list(place = jsonlite::unbox(place)), if (numbered) list(numbered = jsonlite::unbox(TRUE)), if (other) list(other = jsonlite::unbox(TRUE)), made)
  }
  walk <- function(x, at, place, numbered = FALSE) {
    if (is.data.frame(x) && !is.null(attr(x, "row.names"))) return(add(at, place, numbered, function() table_of(x)))
    if (!isS4(x) && (is.atomic(x) || is.list(x)) && (length(dim(x)) == 2 || inherits(x, "table") && length(dim(x)) == 1)) return(add(at, place, numbered, function() table_of(x)))
    # A gt table says it's a list too
    if (is.list(x) && (!is.object(x) || inherits(x, c("list", "by"))) && !inherits(x, "gt_tbl")) {
      for (i in seq_along(x)) {
        name <- names(x)[i]
        none <- is.null(name) || is.na(name) || !nzchar(name)
        walk(.subset2(x, i), c(at, if (none) i else name), i, numbered || none)
      }
      return(invisible())
    }
    if (is.null(x) || is.atomic(x) && !isS4(x) || is.function(x) || is.environment(x) && !is.object(x) || is.language(x) || typeof(x) == "externalptr") {
      return(add(at, place, numbered, function() fail("It isn't a data frame, a matrix or a model."), TRUE))
    }
    if (inherits(x, "gt_tbl")) return(add(at, place, numbered, function() fail("It is a gt table. Save the data frame it's made from instead, or gt::extract_body() of it.")))
    add(at, place, numbered, function() table_of(tidied(x, character())))
  }
  walk(x, character(), 1)
  found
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
  values <- if (wants_tables) NULL else plain(object)
  if (!wants_tables && kept == 0) fail(if (left) "It holds nothing but functions, environments, calls or formulas, which aren't values." else "It holds no values.")
  json <- if (wants_tables) jsonlite::toJSON(list(tables = tables_of(object)), na = "null") else jsonlite::toJSON(values, digits = NA, auto_unbox = TRUE, na = "null")
  size <- nchar(json, "bytes")
  if (size > most && wants_tables) fail("Its tables are ", ceiling(size / 1048576), " MB as JSON, and can be up to ", most / 1048576, " MB. Save only those the paper shows.")
  if (size > most) fail("Its values are ", ceiling(size / 1048576), " MB as JSON, and a values file can be up to ", most / 1048576, " MB. Save only what the text needs.")
  write_text(json)
  if (retry) quit(save = "no", status = 4)
}, told = function(e) tell(conditionMessage(e)), error = function(e) tell(paste0("R stopped: ", conditionMessage(e), ".")))
`;
