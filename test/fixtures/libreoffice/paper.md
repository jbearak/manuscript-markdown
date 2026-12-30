---
title: "Rates by region: an example"
author: Ann Smith
timezone: -05:00
bibliography: paper.bib
---

# Links

See [the *methods*](#methods), [the site](https://example.org) and <https://example.org>, or
[a file](tables/rates.xlsx?raw=1) with [`rates.csv`](data/rates.csv). The [part on
`rates.rds` files](guide.md#rates) goes on [to
the next line](https://example.org/a). A [long one](#a-heading-whose-name-is-longer-than-forty-characters) too.

Right after a link is [a note](https://example.org)[^n] or [an equation](guide.md)$x$, a
[picture](guide.md)![A chart.](chart.png){width=0.5in} or [another](guide.md)[*link* with $y$](guide.md#rates).
A [place](#a%41%2Db) and [the file itself](guide.md "A guide").

# Comments and changes

Rates rose for{#7} {~~political~>other~~}{@Ann (2026-01-05 10:00)} {/7}and {==technical==}{>>@Bo (2026-01-05 11:00) | Which?<<} reasons.{~~[@smith2020; @doe2021]~>[@doe2021]~~}{@Ann (2026-01-05 10:00)}

{#7>>@Bo (2026-01-05 11:00) | Say why.<<}

They {==fell==}{>>@Ann (2026-01-06 10:00) | When?<<}{>>@Bo (2026-01-06 11:00) | In May.<<} later, {++as $x$ did,++} and {--rose
again--}{@Ann (2026-01-05 10:00)}[@smith2020] after that.[^n]

One {++$x$ added++} and {--one --}$x${-- between--} two.

New are {++[a *cut* link](guide.md#rates), $z$ [and](guide.md) more++}{@Ann (2026-01-05 10:00)}, and
{==$a + b$ too==}{>>@Ann (2026-01-07 10:00) | Same?<<} and {==[the guide](guide.md "A guide")==}{>>@Ann (2026-01-07 10:00) | Same?<<}{>>@Bo (2026-01-08 10:00) | Yes.<<}.

See {==[the rates](guide.md#rates "Rates")==}{>>@Ann (2026-01-07 11:00) | These?<<}, [the guide](guide.md){==$a + b$==}{>>@Ann (2026-01-07 11:00) | Sum?<<},
{++[over
lines](guide.md)++}{@Ann (2026-01-05 10:00)} and {--[over
others](guide.md#rates)--}{@Ann (2026-01-05 10:00)}.

Most *{#8}did{/8}{#8>>@Ann (2026-01-06 12:00) | How many?<<}* and {==some

didn't==}{>>@Bo (2026-01-06 12:00) | Which?<<} at all. One is [{#9}in{/9}{#9>>@Ann (2026-01-06 13:00) | In what?<<} a link](https://example.org).

[^n]: A note with $\hat{\beta}$ and [a link](https://example.org).

# Notes

Rates[^kinds] are births[^same] per person,[^same] and counts[^twin] are not.[^kinds]

[^kinds]: Of two kinds:

    - one, and
    - __another__

    > As quoted.

[^same]: The same text.

[^twin]: The same text.

# Methods

The model is $y_{it} = \alpha_i + \mathbf{x}_{it}\beta + \varepsilon_{it}$, with $p < .05$ and $\bar{x}$:

\begin{align}
y &= a + b \\
z &= \text{a rate} \times 1000
\end{align}

and $\begin{pmatrix} a & b \\ c & d \end{pmatrix}$, or

$$\hat{y} = \frac{1}{n} \sum_{i=1}^{n} x_i$$

$n$

In $\text{births in 2010 to 2015} \in \mathbb{R}$, $\bigcup_{i=1}^n A_i$ and $\beta_{\text{sum}} \bm{x}$ are signs, as is
$\text{Sum} = \mathrm{Log}(x) + \operatorname{int}(A)$.

| Term          | Value |
| ------------- | ----: |
| $\beta_1 = 2$ | $n$   |
| **Rate**      | 1.25  |

Text right above code.
```r

x <- 1
```

<!-- style: aside -->
An aside in a style of its own.
<!-- /style -->

![**Rates.** By region.[@gone2020] Bars show errors.](chart.png){#fig-rates width=2in}

![The same again.](chart.png){#fig-again width=1in}

Both @fig-rates and @fig-again show it.



[A link](guide.md) can start a paragraph.



[@smith2020] can too.

* * *

<!-- landscape -->

A wide page, with the sources:

<!-- references -->

<!-- /landscape -->

The end, by {==one count==}{>>@Ann (2026-01-06 14:00) | Whose?<<}[@smith2020].
