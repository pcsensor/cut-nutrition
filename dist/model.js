"use strict";

const Nutrition = (() => {
  const example = Object.freeze({
    sex: "male", age: 25, height: 175, weight: 75,
    activity: 1.375, deficit: 15, protein: 1.8, fat: 25
  });

  function between(value, min, max) {
    return Number.isFinite(value) && value >= min && value <= max;
  }

  function validProfile(p) {
    return p && ["male", "female"].includes(p.sex)
      && Number.isInteger(p.age) && between(p.age, 18, 120)
      && between(p.height, 100, 250) && between(p.weight, 25, 500)
      && [1.2, 1.375, 1.55, 1.725, 1.9].includes(p.activity)
      && Number.isInteger(p.deficit) && between(p.deficit, 10, 20)
      && [1.2, 1.6, 1.8, 2, 2.2].includes(p.protein)
      && Number.isInteger(p.fat) && between(p.fat, 20, 35);
  }

  function calculate(p) {
    const bmr = 10 * p.weight + 6.25 * p.height - 5 * p.age + (p.sex === "male" ? 5 : -161);
    const tdee = bmr * p.activity;
    const deficitCalories = tdee * (p.deficit / 100);
    const target = tdee - deficitCalories;
    const protein = p.weight * p.protein;
    const fat = target * p.fat / 100 / 9;
    const carb = (target - protein * 4 - fat * 9) / 4;
    return { bmr, tdee, deficitCalories, target, protein, fat, carb, bmi: p.weight / (p.height / 100) ** 2 };
  }

  function validMealRatios(ratios) {
    return Array.isArray(ratios) && ratios.length === 3
      && ratios.every(value => Number.isInteger(value) && between(value, 0, 100))
      && ratios.reduce((total, value) => total + value, 0) === 100;
  }

  function distribute(total, ratios) {
    const shares = ratios.map((ratio, index) => {
      const share = total * ratio / 100;
      return { index, value: Math.floor(share), remainder: share % 1 };
    });
    const remaining = total - shares.reduce((sum, share) => sum + share.value, 0);
    const order = [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
    for (const share of order.slice(0, remaining)) share.value += 1;
    return shares.map(share => share.value);
  }

  return { example, calculate, validProfile, validMealRatios, distribute };
})();
