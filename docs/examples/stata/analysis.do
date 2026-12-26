webuse lbw

putexcel set results.xlsx, replace
regress bwt smoke age
putexcel A1 = matrix(r(table)), names
