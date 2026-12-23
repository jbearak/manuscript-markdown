fit <- lm(bwt ~ smoke + age, data = MASS::birthwt)
ci <- confint(fit)["smoke", ]
difference <- sprintf("%.0f g (95%% CI %.0f to %.0f)",
                      coef(fit)["smoke"], ci[1], ci[2])

yaml::write_yaml(list(
  births = nobs(fit),
  smoked = mean(MASS::birthwt$smoke),
  difference = difference
), "results.yml")
