---
title: "Rates by region: an example"
author: Ann Smith
timezone: -05:00
bibliography: paper.bib
---

# Links

See [the *methods*](#methods), [the site](https://example.org) and <https://example.org>, or
[a file](tables/rates.xlsx?raw=1) with [`rates.csv`](data/rates.csv). The [part on
`rates.rds` files](guide.md#rates) goes on at length [to
the next line](https://example.org/a). A [long one](#a-heading-whose-name-is-longer-than-forty-characters) too.

# Comments and changes

**Rates rose** for{#7} {~~political~>other~~}{@Ann (2026-01-05 10:00)} {/7}and {==technical==}{>>@Bo (2026-01-05 11:00) | Which?<<} reasons.{~~[@smith2020; @doe2021]~>[@doe2021]~~}{@Ann (2026-01-05 10:00)}

{#7>>@Bo (2026-01-05 11:00) | Say why.<<}

They {==fell==}{>>@Ann (2026-01-06 10:00) | When?<<}{>>@Bo (2026-01-06 11:00) | In May.<<} later, {++as $x$ did,++} and {--rose
again--}{@Ann (2026-01-05 10:00)}[@smith2020] after that.[^n]

One {++$x$ added++} and {--one --}$x${-- between--} two.

Most *{#8}did{/8}{#8>>@Ann (2026-01-06 12:00) | How many?<<}* and {==some

didn't==}{>>@Bo (2026-01-06 12:00) | Which?<<} at all.

[^n]: A note with $\hat{\beta}$ and [a link](https://example.org).

# Methods

{==The model==}{>>@Cy | Whose?<<} is $y_{it} = \alpha_i + \mathbf{x}_{it}\beta + \varepsilon_{it}$, with $p < .05$ and $\bar{x}$:

\begin{align}
y &= a + b \\
z &= \text{a rate} \times 1000
\end{align}

and $\begin{pmatrix} a & b \\ c & d \end{pmatrix}$, or

$$\hat{y} = \frac{1}{n} \sum_{i=1}^{n} x_i$$

$n$

| Term          | Value |
| ------------- | ----- |
| $\beta_1 = 2$ | $n$   |
| **Rate**      | 1.25  |

Text right above code.
```r

x <- 1
```

<!-- style: aside -->
A note in a style of its own.
<!-- /style -->

![**Rates.** By region. New bars.[@gone2020] Bars show errors.](chart.png){#fig-rates width=2in}

![The same again.](chart.png){#fig-again width=1in}

Both @fig-rates and @fig-again show it.
