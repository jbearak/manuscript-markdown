fit <- lm(bwt ~ smoke + age, data = MASS::birthwt)

results <- broom::tidy(fit, conf.int = TRUE)
write.csv(results, "results.csv", row.names = FALSE)
