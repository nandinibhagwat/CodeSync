const express=require("express");
const { signup, login, logout } = require("../controllers/user.controller");
const { auth } = require("../middleware/auth");
const { authLimiter } = require("../middleware/rateLimit");
const router=express.Router();

router.post("/signup",authLimiter,signup);

router.post("/login",authLimiter,login);

router.post("/logout",logout);

router.get("/me",auth,async(req,res)=>{
    res.status(200).json({success:true,user:req.user});
});

module.exports=router;