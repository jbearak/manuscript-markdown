fit <- lm(bwt ~ smoke + age, data = MASS::birthwt)

yaml::write_yaml(list(
  births = nobs(fit),
  difference = coef(fit)[["smoke"]]
), "results.yml")
